import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { asProjectCandidateSetId, styleDependencyGraphIdOf } from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { discoverProjectCandidates } from "../src/oxide-scanner";
import {
  completeOptionalNativeRoster,
  NATIVE_SELECTION_POLICY_VERSION,
  styleCompileNativeAuthority,
} from "./native-fixture";
import {
  inspectStyleGraphEnvelope,
  projectCandidateSetIdOf,
  styleArtifactIdOf,
  styleArtifactPayload,
  styleCompileInputIdOf,
  styleCompileInputPayload,
  styleEvidenceIdOf,
  styleEvidencePayload,
  StyleCompileIdentityError,
  STYLE_GRAPH_LIMITS,
  type StyleArtifactIdentityInput,
  type StyleCompileIdentityInput,
  type StyleEvidenceIdentityInput,
  type StyleGraphLimits,
} from "../src/identity";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const B3 = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;

function native(integrity: string): StyleCompileIdentityInput["selectedNative"] {
  return {
    oxide: {
      role: "oxide",
      wrapper: {
        name: "@tailwindcss/oxide",
        version: "4.3.2",
        integrity: "sha512-oxide-wrapper",
      },
      binding: {
        name: "@tailwindcss/oxide-linux-x64-gnu",
        version: "4.3.2",
        integrity,
      },
      policyVersion: "style-native-selection-v2",
    },
    lightningcss: {
      role: "lightningcss",
      wrapper: {
        name: "lightningcss",
        version: "1.32.0",
        integrity: "sha512-lightning-wrapper",
      },
      binding: {
        name: "lightningcss-linux-x64-gnu",
        version: "1.32.0",
        integrity: "sha512-lightning",
      },
      policyVersion: "style-native-selection-v2",
    },
    policyVersion: "style-native-selection-v2",
  };
}

function underLimitEnvelope(): StyleGraphLimits {
  return {
    fileCount: 0,
    graphDepth: 0,
    totalBytes: 0,
    globMatches: 0,
    candidateCount: 0,
    candidateBytes: 0,
    assetCount: 0,
    assetBytes: 0,
    outputBytes: 0,
  };
}

async function compileInput(
  overrides: Partial<StyleCompileIdentityInput> = {},
): Promise<StyleCompileIdentityInput> {
  return {
    logicalRoot: "style.css",
    graphId: await styleDependencyGraphIdOf([]),
    candidateDiscovery: "nf",
    sourceMatchSet: ["app/main.tsx"],
    candidateSetId: projectCandidateSetIdOf([]),
    assets: [{ logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "image/png" }],
    catalogAuthorityId: "catalog-authority-v1",
    toolchain: {
      tailwindVersion: "4.3.2",
      tailwindIntegrity: "sha512-tailwind",
      oxideVersion: "4.3.2",
      lightningcssVersion: "1.32.0",
    },
    safetyPolicyId: "safety-v1",
    resolverPolicyId: "resolver-v1",
    optimizerPreset: "lightning-two-pass-v1",
    selectedNative: native("sha512-oxide"),
    ...overrides,
  };
}

function artifactInput(
  overrides: Partial<StyleArtifactIdentityInput> = {},
): StyleArtifactIdentityInput {
  return {
    css: ".flex{display:flex}",
    assets: [
      {
        logicalPath: "logo.png",
        contentId: B3("a"),
        byteLength: 4,
        mimeType: "image/png",
      },
    ],
    urlRewritePolicy: { version: "style-url-rewrite-v1" },
    ...overrides,
  };
}

function evidenceInput(
  overrides: Partial<StyleEvidenceIdentityInput> = {},
): StyleEvidenceIdentityInput {
  return {
    paths: ["app/main.tsx"],
    spans: [{ path: "app/main.tsx", start: 10, end: 14 }],
    oxideSites: [{ logicalPath: "app/main.tsx", candidate: "flex", utf16Offset: 32 }],
    nfSites: [{ candidate: "flex", occurrencePath: "0.2.0", modulePath: "app/main.tsx" }],
    importChains: [["style.css", "tailwindcss"]],
    sourceMaps: ['{"version":3}'],
    ...overrides,
  };
}

const UTF16_FIRST_PATH = "\u{10000}.css";
const UTF8_FIRST_PATH = "\uE000.css";

function utf8Compare(left: string, right: string): number {
  const aa = new TextEncoder().encode(left);
  const bb = new TextEncoder().encode(right);
  const n = Math.min(aa.length, bb.length);
  for (let i = 0; i < n; i += 1) {
    if (aa[i] !== bb[i]) return aa[i]! - bb[i]!;
  }
  return aa.length - bb.length;
}

function jsonSafeGraphLimitNumber(
  value: number,
): number | "NaN" | "Infinity" | "-Infinity" | "unsafe-integer" {
  if (Number.isFinite(value) && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return "unsafe-integer";
  }
  if (Number.isFinite(value)) return value;
  if (Number.isNaN(value)) return "NaN";
  return value > 0 ? "Infinity" : "-Infinity";
}

function identityErrorSurface(error: unknown): string {
  const err = error as Error & {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly reason?: unknown;
    readonly field?: unknown;
    readonly repair?: unknown;
  };
  return JSON.stringify({
    message: err.message,
    name: err.name,
    code: err.code,
    fault: err.fault,
    reason: err.reason,
    field: err.field,
    repair: err.repair,
  });
}

function expectCompileIdentityRefusal(
  run: () => unknown,
  reason:
    | "duplicate-logical-path"
    | "invalid-native-role"
    | "invalid-native-wrapper"
    | "invalid-asset-byte-length"
    | "invalid-asset-logical-path"
    | "invalid-asset-content-id"
    | "invalid-evidence-span-start"
    | "invalid-evidence-span-end"
    | "invalid-evidence-span-range"
    | "invalid-oxide-utf16-offset"
    | "invalid-structure"
    | "invalid-text"
    | "invalid-logical-path"
    | "invalid-content-id"
    | "invalid-byte-length",
  phase: "compile-input" | "artifact" | "evidence",
  attacker?: string,
  field?: string,
): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(StyleCompileIdentityError);
  expect(thrown).not.toBeInstanceOf(RangeError);
  expect(thrown).not.toBeInstanceOf(TypeError);
  expect(thrown).toEqual(
    expect.objectContaining({
      name: "StyleCompileIdentityError",
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
      reason,
      repair: {
        id: "report-system-fault",
        params: { component: "identity", phase },
      },
      ...(field === undefined ? {} : { field }),
    }),
  );
  const surface = identityErrorSurface(thrown);
  expect(surface).not.toMatch(/KST_MALFORMED_WIRE_INPUT/);
  expect(() => JSON.parse(surface)).not.toThrow();
  const repair = (thrown as StyleCompileIdentityError).repair.params;
  expect(Object.keys(repair).sort()).toEqual(["component", "phase"]);
  if (attacker !== undefined) expect(surface).not.toContain(attacker);
}

function readUvarint(
  bytes: Uint8Array,
  start: number,
): { readonly value: number; readonly end: number } {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (;;) {
    const byte = bytes[offset++]!;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, end: offset };
    shift += 7;
  }
}

function readText(
  bytes: Uint8Array,
  start: number,
): { readonly value: string; readonly end: number } {
  const length = readUvarint(bytes, start);
  const end = length.end + length.value;
  return { value: new TextDecoder().decode(bytes.subarray(length.end, end)), end };
}

describe("ProjectCandidateSetId", () => {
  test("sorts and dedupes tokens so input order is not identity-bearing", () => {
    const first = projectCandidateSetIdOf(["p-4", "flex", "p-4"]);
    const second = projectCandidateSetIdOf(["flex", "p-4"]);
    expect(first).toBe(second);
    expect(first).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(asProjectCandidateSetId(first)).toBe(first);
  });

  test("bytewise sort/dedupe is UTF-8 order, not JS UTF-16 sort", () => {
    const unordered = [
      "p-4",
      "flex",
      "p-4",
      UTF16_FIRST_PATH.replace(".css", ""),
      UTF8_FIRST_PATH.replace(".css", ""),
    ];
    const id = projectCandidateSetIdOf(unordered);
    expect(id).toBe(
      projectCandidateSetIdOf(
        [
          UTF8_FIRST_PATH.replace(".css", ""),
          "flex",
          "p-4",
          UTF16_FIRST_PATH.replace(".css", ""),
        ].sort(utf8Compare),
      ),
    );
    expect([...unordered].sort()).not.toEqual([...new Set(unordered)].sort(utf8Compare));
  });

  test("style scanner caps stay at 50_000/1_000", () => {
    expect(STYLE_GRAPH_LIMITS.candidateCount).toBe(50_000);
    expect(STYLE_GRAPH_LIMITS.candidateBytes).toBe(1_000);
    const withinScannerLimit = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      candidateCount: STYLE_GRAPH_LIMITS.candidateCount,
    });
    expect(withinScannerLimit).toEqual({ ok: true });
    const overScannerLimit = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      candidateCount: STYLE_GRAPH_LIMITS.candidateCount + 1,
    });
    expect(overScannerLimit).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        repair: { params: { axis: "candidateCount" } },
      },
    });
    expect(() =>
      discoverProjectCandidates({
        sourceSet: {
          documents: [],
          sourceNone: true,
          includeGlobs: [],
          excludeGlobs: [],
          inlineSafelist: ["flex", "flex", "p-4"],
        },
      }),
    ).not.toThrow();
    const discovered = discoverProjectCandidates({
      sourceSet: {
        documents: [],
        sourceNone: true,
        includeGlobs: [],
        excludeGlobs: [],
        inlineSafelist: ["flex", "flex", "p-4"],
      },
    });
    expect(discovered.tokens).toEqual(["flex", "p-4"]);
    expect(discovered.candidateSetId).toBe(projectCandidateSetIdOf(["p-4", "flex"]));
  });

  test("include-union and globstar match sets move compile identity exactly", async () => {
    const graphId = await styleDependencyGraphIdOf([]);
    const native = styleCompileNativeAuthority();
    function compileOf(
      sourceMatchSet: readonly string[],
      candidateSetId: ReturnType<typeof projectCandidateSetIdOf>,
    ) {
      return styleCompileInputIdOf({
        logicalRoot: "style.css",
        graphId,
        candidateDiscovery: "nf",
        sourceMatchSet,
        candidateSetId,
        assets: [],
        catalogAuthorityId: "catalog-authority-v1",
        toolchain: {
          tailwindVersion: "4.3.2",
          tailwindIntegrity: "sha512-tailwind",
          oxideVersion: "4.3.2",
          lightningcssVersion: "1.32.0",
        },
        safetyPolicyId: "safety-v1",
        resolverPolicyId: "resolver-v1",
        optimizerPreset: "lightning-two-pass-v1",
        selectedNative: native,
      });
    }

    const zero = {
      logicalPath: "app/card.tsx",
      kind: "project-module" as const,
      extension: "tsx",
      content: `const root = <section class="flex">Ok</section>;\n`,
    };
    const many = {
      logicalPath: "app/a/b/c.tsx",
      kind: "project-module" as const,
      extension: "tsx",
      content: `const root = <section class="flex">Ok</section>;\n`,
    };
    const lib = {
      logicalPath: "lib/widget.tsx",
      kind: "project-module" as const,
      extension: "tsx",
      content: `const root = <section class="hidden">Ok</section>;\n`,
    };
    const shallow = discoverProjectCandidates({
      sourceSet: {
        documents: [zero, lib],
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
        excludeGlobs: [],
        inlineSafelist: [],
      },
    });
    const deep = discoverProjectCandidates({
      sourceSet: {
        documents: [zero, many, lib],
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx"],
        excludeGlobs: [],
        inlineSafelist: [],
      },
    });
    expect(shallow.sourceMatchSet).toEqual(["app/card.tsx"]);
    expect(deep.sourceMatchSet).toEqual(["app/a/b/c.tsx", "app/card.tsx"]);
    expect(deep.candidateSetId).toBe(shallow.candidateSetId);
    expect(compileOf(deep.sourceMatchSet, deep.candidateSetId)).not.toBe(
      compileOf(shallow.sourceMatchSet, shallow.candidateSetId),
    );

    const disjoint = discoverProjectCandidates({
      sourceSet: {
        documents: [zero, lib],
        sourceNone: true,
        includeGlobs: ["app/**/*.tsx", "lib/**/*.tsx"],
        excludeGlobs: [],
        inlineSafelist: [],
      },
    });
    expect(disjoint.sourceMatchSet).toEqual(["app/card.tsx", "lib/widget.tsx"]);
    expect(disjoint.tokens).toEqual(expect.arrayContaining(["flex", "hidden"]));
    expect(disjoint.candidateSetId).not.toBe(shallow.candidateSetId);
    expect(compileOf(disjoint.sourceMatchSet, disjoint.candidateSetId)).not.toBe(
      compileOf(shallow.sourceMatchSet, shallow.candidateSetId),
    );
  });
});

describe("StyleCompileInputId", () => {
  test("selected native binding is compile-input authority", async () => {
    const base = await compileInput();
    const moved = await compileInput({
      selectedNative: native("sha512-oxide-swapped"),
    });
    expect(styleCompileInputIdOf(moved)).not.toBe(styleCompileInputIdOf(base));
    const live = styleCompileNativeAuthority();
    const withLive = await compileInput({ selectedNative: live });
    expect(styleCompileInputIdOf(withLive)).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expect(live.policyVersion).toBe(NATIVE_SELECTION_POLICY_VERSION);
  });

  test("the complete optional roster is not a compile-id input", async () => {
    const base = await compileInput();
    const withRoster = {
      ...base,
      optionalNativeRoster: completeOptionalNativeRoster(),
      rosterJson: JSON.stringify(completeOptionalNativeRoster()),
    };
    expect(styleCompileInputIdOf(withRoster)).toBe(styleCompileInputIdOf(base));
  });

  test("catalog, safety, optimizer, filled graph, mode, and source match set move compile id", async () => {
    const base = await compileInput();
    const baseline = styleCompileInputIdOf(base);
    const filledGraph = await styleDependencyGraphIdOf([
      {
        logicalPath: "extra.css",
        contentId: B3("1"),
        byteLength: 12,
        kind: "css",
        trustClass: "open-workspace",
        resolutionKind: "project-relative",
      },
    ]);
    const variants = [
      await compileInput({ catalogAuthorityId: "catalog-authority-v2" }),
      await compileInput({ safetyPolicyId: "safety-v2" }),
      await compileInput({ resolverPolicyId: "resolver-v2" }),
      await compileInput({ optimizerPreset: "lightning-two-pass-v2" }),
      await compileInput({ graphId: filledGraph }),
      await compileInput({
        graphId: await styleDependencyGraphIdOf([]),
        logicalRoot: "styles/app.css",
      }),
      await compileInput({ candidateDiscovery: "tailwind-scanner" }),
      await compileInput({ sourceMatchSet: ["app/main.tsx", "app/card.tsx"] }),
      await compileInput({ candidateSetId: projectCandidateSetIdOf(["flex"]) }),
    ];
    expect(styleCompileInputIdOf(variants[4]!)).not.toBe(baseline);
    expect(variants.map(styleCompileInputIdOf)).not.toContain(baseline);
    expect(new Set(variants.map(styleCompileInputIdOf)).size).toBe(variants.length);
  });

  test("selected wrapper and binding role, name, version, integrity, and policy move compile id", async () => {
    const base = await compileInput();
    const baseline = styleCompileInputIdOf(base);
    const oxide = base.selectedNative.oxide;
    const lightning = base.selectedNative.lightningcss;
    const oxideMoves = [
      { ...oxide, wrapper: { ...oxide.wrapper, name: "@tailwindcss/oxide-moved" } },
      { ...oxide, wrapper: { ...oxide.wrapper, version: "4.3.3" } },
      { ...oxide, wrapper: { ...oxide.wrapper, integrity: "sha512-oxide-wrapper-b" } },
      { ...oxide, binding: { ...oxide.binding, name: "@tailwindcss/oxide-linux-x64-musl" } },
      { ...oxide, binding: { ...oxide.binding, version: "4.3.3" } },
      { ...oxide, binding: { ...oxide.binding, integrity: "sha512-oxide-b" } },
    ];
    const lightningMoves = [
      { ...lightning, wrapper: { ...lightning.wrapper, name: "lightningcss-moved" } },
      { ...lightning, wrapper: { ...lightning.wrapper, version: "1.32.1" } },
      { ...lightning, wrapper: { ...lightning.wrapper, integrity: "sha512-lightning-wrapper-b" } },
      { ...lightning, binding: { ...lightning.binding, name: "lightningcss-linux-x64-musl" } },
      { ...lightning, binding: { ...lightning.binding, version: "1.32.1" } },
      { ...lightning, binding: { ...lightning.binding, integrity: "sha512-lightning-b" } },
    ];
    const moved = [
      ...oxideMoves.map((next) => ({
        ...base,
        selectedNative: { ...base.selectedNative, oxide: next },
      })),
      ...lightningMoves.map((next) => ({
        ...base,
        selectedNative: { ...base.selectedNative, lightningcss: next },
      })),
    ];
    expect(moved.map(styleCompileInputIdOf)).not.toContain(baseline);
    expect(new Set(moved.map(styleCompileInputIdOf)).size).toBe(moved.length);
  });

  test("unknown native role refuses before hashing", async () => {
    const base = await compileInput();
    const role = "javascript";
    const invalid = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...base.selectedNative.oxide, role },
      },
    };
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(invalid as StyleCompileIdentityInput),
      "invalid-native-role",
      "compile-input",
      role,
    );
  });

  test("missing wrapper integrity refuses as KST_STYLE_TRANSFER_INVARIANT_BROKEN without hashing", async () => {
    const base = await compileInput();
    const invalid = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: {
          ...base.selectedNative.oxide,
          wrapper: { ...base.selectedNative.oxide.wrapper, integrity: "" },
        },
      },
    };
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(invalid),
      "invalid-native-wrapper",
      "compile-input",
    );
  });

  test("empty or non-string wrapper and binding fields and non-literal policy refuse as KST_STYLE_TRANSFER_INVARIANT_BROKEN", async () => {
    const base = await compileInput();
    const oxide = base.selectedNative.oxide;
    const emptyName = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, wrapper: { ...oxide.wrapper, name: "" } },
      },
    };
    const emptyVersion = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, wrapper: { ...oxide.wrapper, version: "" } },
      },
    };
    const emptyBindingName = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, binding: { ...oxide.binding, name: "" } },
      },
    };
    const emptyBindingVersion = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, binding: { ...oxide.binding, version: "" } },
      },
    };
    const emptyBindingIntegrity = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        lightningcss: {
          ...base.selectedNative.lightningcss,
          binding: { ...base.selectedNative.lightningcss.binding, integrity: "" },
        },
      },
    };
    const nonStringName = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, wrapper: { ...oxide.wrapper, name: 4 as unknown as string } },
      },
    };
    const badPolicy = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: {
          ...oxide,
          policyVersion: "style-native-selection-v1" as typeof oxide.policyVersion,
        },
      },
    };
    const badSelectedPolicy = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        policyVersion: "style-native-selection-v1" as typeof base.selectedNative.policyVersion,
      },
    };
    const swappedRole = {
      ...base,
      selectedNative: {
        ...base.selectedNative,
        oxide: { ...oxide, role: "lightningcss" as const },
      },
    };
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(emptyName),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(emptyVersion),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(emptyBindingName),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(emptyBindingVersion),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(emptyBindingIntegrity),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(nonStringName),
      "invalid-native-wrapper",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(badPolicy),
      "invalid-native-wrapper",
      "compile-input",
      "style-native-selection-v1",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(badSelectedPolicy),
      "invalid-native-wrapper",
      "compile-input",
      "style-native-selection-v1",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(swappedRole),
      "invalid-native-role",
      "compile-input",
      "lightningcss",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputPayload(emptyName),
      "invalid-native-wrapper",
      "compile-input",
    );
  });

  test("duplicate asset logical paths refuse at compile and artifact identity doors", async () => {
    const left = [
      { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "image/png" },
      { logicalPath: "logo.png", contentId: B3("b"), byteLength: 8, mimeType: "image/jpeg" },
    ];
    const right = [...left].reverse();
    const unique = [
      { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "image/png" },
      { logicalPath: "mark.png", contentId: B3("b"), byteLength: 8, mimeType: "image/jpeg" },
    ];
    const leftInput = await compileInput({ assets: left });
    const rightInput = await compileInput({ assets: right });
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(leftInput),
      "duplicate-logical-path",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(rightInput),
      "duplicate-logical-path",
      "compile-input",
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(artifactInput({ assets: left })),
      "duplicate-logical-path",
      "artifact",
    );
    const uniqueLeft = await compileInput({ assets: unique });
    const uniqueRight = await compileInput({ assets: [...unique].reverse() });
    expect(styleCompileInputIdOf(uniqueLeft)).toBe(styleCompileInputIdOf(uniqueRight));
    expect(styleArtifactIdOf(artifactInput({ assets: unique }))).toBe(
      styleArtifactIdOf(artifactInput({ assets: [...unique].reverse() })),
    );
  });

  test("two host roots with the same logical closure share a compile id", async () => {
    const base = await compileInput();
    const left = { ...base, hostRoot: "/tmp/workspace-a" };
    const right = { ...base, hostRoot: "/var/workspace-b", cwd: process.cwd() };
    expect(styleCompileInputIdOf(left)).toBe(styleCompileInputIdOf(right));
    expect(styleCompileInputIdOf(left)).toBe(styleCompileInputIdOf(base));
  });

  test("compile id is not a function of evidence, promotion, cursor, lease, or time", async () => {
    const base = await compileInput();
    const smuggled = {
      ...base,
      evidenceId: styleEvidenceIdOf(evidenceInput()),
      promotionEpoch: 9,
      cursor: "cursor-1",
      lease: "lease-1",
      timestamp: 1_700_000_000,
    };
    expect(styleCompileInputIdOf(smuggled)).toBe(styleCompileInputIdOf(base));
  });

  test("non-integer asset byteLength refuses as KST_STYLE_TRANSFER_INVARIANT_BROKEN before uvarint", async () => {
    const nanAsset = {
      logicalPath: "logo.png",
      contentId: B3("a"),
      byteLength: Number.NaN,
      mimeType: "image/png",
    };
    const infAsset = { ...nanAsset, byteLength: Number.POSITIVE_INFINITY };
    const negativeAsset = { ...nanAsset, byteLength: -1 };
    const fractionalAsset = { ...nanAsset, byteLength: 1.5 };
    const nanCompile = await compileInput({ assets: [nanAsset] });
    const infCompile = await compileInput({ assets: [infAsset] });
    const fractionalCompile = await compileInput({ assets: [fractionalAsset] });
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(nanCompile),
      "invalid-asset-byte-length",
      "compile-input",
      "NaN",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(infCompile),
      "invalid-asset-byte-length",
      "compile-input",
      "Infinity",
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(artifactInput({ assets: [nanAsset] })),
      "invalid-asset-byte-length",
      "artifact",
      "NaN",
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(artifactInput({ assets: [negativeAsset] })),
      "invalid-asset-byte-length",
      "artifact",
      "-1",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(fractionalCompile),
      "invalid-asset-byte-length",
      "compile-input",
      "1.5",
    );
  });

  test("non-portable asset path and non-b3 content id refuse as KST_STYLE_TRANSFER_INVARIANT_BROKEN at both phases", async () => {
    const badPath = "/tmp/logo.png";
    const badContent = "sha256:not-a-b3-digest";
    const pathAsset = {
      logicalPath: badPath,
      contentId: B3("a"),
      byteLength: 4,
      mimeType: "image/png",
    };
    const contentAsset = {
      logicalPath: "logo.png",
      contentId: badContent,
      byteLength: 4,
      mimeType: "image/png",
    };
    const uppercase = {
      logicalPath: "logo.png",
      contentId: `b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      byteLength: 4,
      mimeType: "image/png",
    };
    const pathCompile = await compileInput({ assets: [pathAsset] });
    const contentCompile = await compileInput({ assets: [contentAsset] });
    const upperCompile = await compileInput({ assets: [uppercase] });
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(pathCompile),
      "invalid-asset-logical-path",
      "compile-input",
      badPath,
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputPayload(pathCompile),
      "invalid-asset-logical-path",
      "compile-input",
      badPath,
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(artifactInput({ assets: [pathAsset] })),
      "invalid-asset-logical-path",
      "artifact",
      badPath,
    );
    expectCompileIdentityRefusal(
      () => styleArtifactPayload(artifactInput({ assets: [pathAsset] })),
      "invalid-asset-logical-path",
      "artifact",
      badPath,
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(contentCompile),
      "invalid-asset-content-id",
      "compile-input",
      badContent,
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(artifactInput({ assets: [contentAsset] })),
      "invalid-asset-content-id",
      "artifact",
      badContent,
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(upperCompile),
      "invalid-asset-content-id",
      "compile-input",
      "A".repeat(CANONICAL_DIGEST_HEX_LENGTH),
    );
  });
});

describe("StyleArtifactId vs StyleEvidenceId", () => {
  test("CSS bytes, asset table, and URL-rewrite policy move artifact id", () => {
    const base = artifactInput();
    const baseline = styleArtifactIdOf(base);
    const moved = [
      artifactInput({ css: ".hidden{display:none}" }),
      artifactInput({
        assets: [
          { logicalPath: "logo.png", contentId: B3("b"), byteLength: 4, mimeType: "image/png" },
        ],
      }),
      artifactInput({
        assets: [
          { logicalPath: "logo.png", contentId: B3("a"), byteLength: 8, mimeType: "image/png" },
        ],
      }),
      artifactInput({
        assets: [
          { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "image/jpeg" },
        ],
      }),
      artifactInput({
        assets: [
          { logicalPath: "mark.png", contentId: B3("a"), byteLength: 4, mimeType: "image/png" },
        ],
      }),
      artifactInput({ urlRewritePolicy: { version: "style-url-rewrite-v2" } }),
    ];
    expect(moved.map(styleArtifactIdOf)).not.toContain(baseline);
    expect(new Set(moved.map(styleArtifactIdOf)).size).toBe(moved.length);
  });

  test("spans, maps, import chains, and Oxide positions move evidence only", () => {
    const artifact = styleArtifactIdOf(artifactInput());
    const baseEvidence = styleEvidenceIdOf(evidenceInput());
    expect(styleArtifactIdOf(artifactInput())).toBe(artifact);
    expect(
      styleEvidenceIdOf(
        evidenceInput({
          spans: [{ path: "app/main.tsx", start: 11, end: 15 }],
        }),
      ),
    ).not.toBe(baseEvidence);
    expect(
      styleEvidenceIdOf(
        evidenceInput({
          oxideSites: [{ logicalPath: "app/main.tsx", candidate: "flex", utf16Offset: 99 }],
        }),
      ),
    ).not.toBe(baseEvidence);
    expect(
      styleEvidenceIdOf(
        evidenceInput({
          importChains: [["style.css", "project-theme.css"]],
        }),
      ),
    ).not.toBe(baseEvidence);
    expect(
      styleEvidenceIdOf(
        evidenceInput({
          sourceMaps: ['{"version":3,"file":"generated.css"}'],
        }),
      ),
    ).not.toBe(baseEvidence);
    const smuggledEvidence = {
      ...artifactInput(),
      spans: [{ path: "app/main.tsx", start: 11, end: 15 }],
      sourceMaps: ['{"version":3}'],
      importChains: [["style.css"]],
      oxideSites: [{ logicalPath: "app/main.tsx", candidate: "flex", utf16Offset: 99 }],
    };
    expect(styleArtifactIdOf(smuggledEvidence)).toBe(artifact);
  });

  test("association-only Oxide/NF path swap moves StyleEvidenceId; ordering-only does not", () => {
    const oxideA = { logicalPath: "app/a.tsx", candidate: "flex", utf16Offset: 10 };
    const oxideB = { logicalPath: "app/b.tsx", candidate: "grid", utf16Offset: 20 };
    const nfA = { candidate: "flex", occurrencePath: "root/0", modulePath: "app/a.tsx" };
    const nfB = { candidate: "grid", occurrencePath: "root/1", modulePath: "app/b.tsx" };
    const base = evidenceInput({
      paths: ["app/a.tsx", "app/b.tsx"],
      oxideSites: [oxideA, oxideB],
      nfSites: [nfA, nfB],
    });
    const swappedOxide = evidenceInput({
      paths: ["app/a.tsx", "app/b.tsx"],
      oxideSites: [
        { logicalPath: "app/a.tsx", candidate: "grid", utf16Offset: 20 },
        { logicalPath: "app/b.tsx", candidate: "flex", utf16Offset: 10 },
      ],
      nfSites: [nfA, nfB],
    });
    const swappedNf = evidenceInput({
      paths: ["app/a.tsx", "app/b.tsx"],
      oxideSites: [oxideA, oxideB],
      nfSites: [
        { candidate: "flex", occurrencePath: "root/0", modulePath: "app/b.tsx" },
        { candidate: "grid", occurrencePath: "root/1", modulePath: "app/a.tsx" },
      ],
    });
    const reordered = evidenceInput({
      paths: ["app/b.tsx", "app/a.tsx"],
      oxideSites: [oxideB, oxideA],
      nfSites: [nfB, nfA],
    });
    expect(styleEvidenceIdOf(swappedOxide)).not.toBe(styleEvidenceIdOf(base));
    expect(styleEvidenceIdOf(swappedNf)).not.toBe(styleEvidenceIdOf(base));
    expect(styleEvidenceIdOf(reordered)).toBe(styleEvidenceIdOf(base));
  });

  test("evidence span and oxide offset numerics refuse as KST_STYLE_TRANSFER_INVARIANT_BROKEN before uvarint", () => {
    const nanStart = evidenceInput({
      spans: [{ path: "app/main.tsx", start: Number.NaN, end: 14 }],
    });
    const negStart = evidenceInput({
      spans: [{ path: "app/main.tsx", start: -1, end: 14 }],
    });
    const infEnd = evidenceInput({
      spans: [{ path: "app/main.tsx", start: 10, end: Number.POSITIVE_INFINITY }],
    });
    const fracEnd = evidenceInput({
      spans: [{ path: "app/main.tsx", start: 10, end: 1.5 }],
    });
    const inverted = evidenceInput({
      spans: [{ path: "app/main.tsx", start: 14, end: 10 }],
    });
    const infOffset = evidenceInput({
      oxideSites: [
        { logicalPath: "app/main.tsx", candidate: "flex", utf16Offset: Number.POSITIVE_INFINITY },
      ],
    });
    const negOffset = evidenceInput({
      oxideSites: [{ logicalPath: "app/main.tsx", candidate: "flex", utf16Offset: -1 }],
    });
    const unsafeOffset = evidenceInput({
      oxideSites: [
        {
          logicalPath: "app/main.tsx",
          candidate: "flex",
          utf16Offset: Number.MAX_SAFE_INTEGER + 1,
        },
      ],
    });
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(nanStart),
      "invalid-evidence-span-start",
      "evidence",
      "NaN",
    );
    expectCompileIdentityRefusal(
      () => styleEvidencePayload(nanStart),
      "invalid-evidence-span-start",
      "evidence",
      "NaN",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(negStart),
      "invalid-evidence-span-start",
      "evidence",
      "-1",
    );
    expectCompileIdentityRefusal(
      () => styleEvidencePayload(infEnd),
      "invalid-evidence-span-end",
      "evidence",
      "Infinity",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(fracEnd),
      "invalid-evidence-span-end",
      "evidence",
      "1.5",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(inverted),
      "invalid-evidence-span-range",
      "evidence",
    );
    expectCompileIdentityRefusal(
      () => styleEvidencePayload(inverted),
      "invalid-evidence-span-range",
      "evidence",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(infOffset),
      "invalid-oxide-utf16-offset",
      "evidence",
      "Infinity",
    );
    expectCompileIdentityRefusal(
      () => styleEvidencePayload(negOffset),
      "invalid-oxide-utf16-offset",
      "evidence",
      "-1",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(unsafeOffset),
      "invalid-oxide-utf16-offset",
      "evidence",
    );
  });

  test("activation and transport fields do not move artifact id", () => {
    const base = artifactInput();
    const smuggled = {
      ...base,
      hostname: "preview.local",
      chunk: 3,
      retry: 2,
      lease: "lease-9",
      timestamp: 1_700_000_000,
      cursor: "c1",
    };
    expect(styleArtifactIdOf(smuggled)).toBe(styleArtifactIdOf(base));
  });
});

describe("style graph limits", () => {
  test("style limits are a separate table from live production safety limits", () => {
    expect(STYLE_GRAPH_LIMITS).toEqual(
      expect.objectContaining({
        fileCount: expect.any(Number),
        graphDepth: expect.any(Number),
        totalBytes: expect.any(Number),
        globMatches: expect.any(Number),
        candidateCount: expect.any(Number),
        candidateBytes: expect.any(Number),
        assetCount: expect.any(Number),
        assetBytes: expect.any(Number),
        outputBytes: expect.any(Number),
      }),
    );
    expect(Object.keys(STYLE_GRAPH_LIMITS).sort()).toEqual([
      "assetBytes",
      "assetCount",
      "candidateBytes",
      "candidateCount",
      "fileCount",
      "globMatches",
      "graphDepth",
      "outputBytes",
      "totalBytes",
    ]);
  });

  test("over-limit envelope refuses KST_STYLE_GRAPH_TOO_LARGE before any compile", () => {
    const over = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      fileCount: STYLE_GRAPH_LIMITS.fileCount + 1,
    });
    expect(over).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        fault: "user",
        repair: {
          id: "reduce-style-graph",
          params: {
            axis: "fileCount",
            limit: STYLE_GRAPH_LIMITS.fileCount,
            actual: STYLE_GRAPH_LIMITS.fileCount + 1,
          },
        },
      },
    });
    const identitySource = readFileSync(path.join(PACKAGE_ROOT, "src/identity.ts"), "utf8");
    expect(identitySource).not.toContain("@tailwindcss/oxide");
    expect(identitySource).not.toMatch(/from ["']lightningcss["']/);
  });

  const GRAPH_LIMIT_AXES = [
    "fileCount",
    "graphDepth",
    "totalBytes",
    "globMatches",
    "candidateCount",
    "candidateBytes",
    "assetCount",
    "assetBytes",
    "outputBytes",
  ] as const satisfies readonly (keyof StyleGraphLimits)[];

  const INVALID_ENVELOPE_VALUES = [
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["negative", -1],
    ["non-integer", 1.5],
    ["unsafe-integer", 2 ** 53],
  ] as const;

  test.each(
    GRAPH_LIMIT_AXES.flatMap((axis) => [
      ...INVALID_ENVELOPE_VALUES.map(([label, value]) => [axis, "actual", label, value] as const),
      ...INVALID_ENVELOPE_VALUES.map(([label, value]) => [axis, "limit", label, value] as const),
      [axis, "over-limit", "limit+1", Number.NaN] as const,
    ]),
  )("envelope refuses KST_STYLE_GRAPH_TOO_LARGE for %s %s %s", (axis, side, label, value) => {
    const actuals: Record<keyof StyleGraphLimits, number> = { ...underLimitEnvelope() };
    const limits: Record<keyof StyleGraphLimits, number> = { ...STYLE_GRAPH_LIMITS };
    let actual: number;
    let limit: number;
    if (side === "actual") {
      actuals[axis] = value;
      actual = value;
      limit = limits[axis];
    } else if (side === "limit") {
      limits[axis] = value;
      actual = actuals[axis];
      limit = value;
    } else {
      actuals[axis] = STYLE_GRAPH_LIMITS[axis] + 1;
      actual = actuals[axis];
      limit = limits[axis];
    }
    void label;
    const result = inspectStyleGraphEnvelope({ ...actuals, limits });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.diagnostic).toEqual({
      code: "KST_STYLE_GRAPH_TOO_LARGE",
      fault: "user",
      repair: {
        id: "reduce-style-graph",
        params: {
          axis,
          limit: jsonSafeGraphLimitNumber(limit),
          actual: jsonSafeGraphLimitNumber(actual),
        },
      },
    });
    const wired = JSON.parse(JSON.stringify(result.diagnostic)) as typeof result.diagnostic;
    expect(wired.repair.params.limit).toBe(jsonSafeGraphLimitNumber(limit));
    expect(wired.repair.params.actual).toBe(jsonSafeGraphLimitNumber(actual));
    expect(wired.repair.params.limit).not.toBeNull();
    expect(wired.repair.params.actual).not.toBeNull();
  });

  test("KST_STYLE_GRAPH_TOO_LARGE keeps negative, fractional, and over-limit values as exact numbers", () => {
    const negative = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      fileCount: -2,
    });
    expect(negative).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        repair: { params: { axis: "fileCount", actual: -2, limit: STYLE_GRAPH_LIMITS.fileCount } },
      },
    });
    const fractional = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      fileCount: 1.25,
    });
    expect(fractional).toMatchObject({
      ok: false,
      diagnostic: {
        repair: { params: { actual: 1.25, limit: STYLE_GRAPH_LIMITS.fileCount } },
      },
    });
    const over = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      fileCount: STYLE_GRAPH_LIMITS.fileCount + 3,
    });
    expect(over).toMatchObject({
      ok: false,
      diagnostic: {
        repair: {
          params: {
            actual: STYLE_GRAPH_LIMITS.fileCount + 3,
            limit: STYLE_GRAPH_LIMITS.fileCount,
          },
        },
      },
    });
  });

  test("KST_STYLE_GRAPH_TOO_LARGE names missing, undefined, and non-number without lying as -Infinity", () => {
    const expectToken = (
      result: ReturnType<typeof inspectStyleGraphEnvelope>,
      actual:
        | "missing"
        | "undefined"
        | "non-number"
        | "NaN"
        | "Infinity"
        | "-Infinity"
        | "unsafe-integer"
        | number,
      limit:
        | "missing"
        | "undefined"
        | "non-number"
        | "NaN"
        | "Infinity"
        | "-Infinity"
        | "unsafe-integer"
        | number = STYLE_GRAPH_LIMITS.fileCount,
    ) => {
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostic).toEqual({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        fault: "user",
        repair: {
          id: "reduce-style-graph",
          params: { axis: "fileCount", limit, actual },
        },
      });
      const wired = JSON.parse(JSON.stringify(result.diagnostic)) as typeof result.diagnostic;
      expect(wired.repair.params.actual).toBe(actual);
      expect(wired.repair.params.limit).toBe(limit);
      if (actual !== "-Infinity") expect(wired.repair.params.actual).not.toBe("-Infinity");
      expect(wired.repair.params.limit).not.toBeNull();
      expect(wired.repair.params.actual).not.toBeNull();
    };
    const { fileCount: _missingActual, ...missingActualRest } = underLimitEnvelope();
    void _missingActual;
    expectToken(inspectStyleGraphEnvelope(missingActualRest as StyleGraphLimits), "missing");
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: undefined as unknown as number,
      }),
      "undefined",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: "4096" as unknown as number,
      }),
      "non-number",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: 1n as unknown as number,
      }),
      "non-number",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: null as unknown as number,
      }),
      "non-number",
    );
    const hostile = {
      valueOf() {
        return Number.POSITIVE_INFINITY;
      },
      toString() {
        return "99";
      },
    };
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: hostile as unknown as number,
      }),
      "non-number",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: Number.NaN,
      }),
      "NaN",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: Number.POSITIVE_INFINITY,
      }),
      "Infinity",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: Number.NEGATIVE_INFINITY,
      }),
      "-Infinity",
    );
    const { fileCount: _missingLimit, ...missingLimitRest } = STYLE_GRAPH_LIMITS;
    void _missingLimit;
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: missingLimitRest as StyleGraphLimits,
      }),
      0,
      "missing",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: { ...STYLE_GRAPH_LIMITS, fileCount: undefined as unknown as number },
      }),
      0,
      "undefined",
    );
    expect(() =>
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: 1n as unknown as number,
      }),
    ).not.toThrow();
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        fileCount: 2 ** 53,
      }),
      "unsafe-integer",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: { ...STYLE_GRAPH_LIMITS, fileCount: 2 ** 53 },
      }),
      0,
      "unsafe-integer",
    );
    const safeOver = inspectStyleGraphEnvelope({
      ...underLimitEnvelope(),
      fileCount: Number.MAX_SAFE_INTEGER,
    });
    expect(safeOver).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        repair: {
          params: {
            axis: "fileCount",
            actual: Number.MAX_SAFE_INTEGER,
            limit: STYLE_GRAPH_LIMITS.fileCount,
          },
        },
      },
    });
    const wiredSafe = JSON.parse(JSON.stringify(safeOver));
    expect(wiredSafe.diagnostic.repair.params.actual).toBe(Number.MAX_SAFE_INTEGER);
    expect(wiredSafe.diagnostic.repair.params.actual).not.toBe("unsafe-integer");
  });

  test("envelope refuses invalid input and own limits containers as KST_STYLE_GRAPH_TOO_LARGE without throwing", () => {
    const expectToken = (
      result: ReturnType<typeof inspectStyleGraphEnvelope>,
      actual: "missing" | "undefined" | "non-number" | number,
      limit: "missing" | "undefined" | "non-number" | number = STYLE_GRAPH_LIMITS.fileCount,
    ) => {
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.diagnostic).toEqual({
        code: "KST_STYLE_GRAPH_TOO_LARGE",
        fault: "user",
        repair: {
          id: "reduce-style-graph",
          params: { axis: "fileCount", limit, actual },
        },
      });
      const wired = JSON.parse(JSON.stringify(result.diagnostic)) as typeof result.diagnostic;
      expect(wired.repair.params.actual).toBe(actual);
      expect(wired.repair.params.limit).toBe(limit);
    };
    expect(() => inspectStyleGraphEnvelope(null as never)).not.toThrow();
    expect(() => inspectStyleGraphEnvelope(undefined as never)).not.toThrow();
    expectToken(inspectStyleGraphEnvelope(null as never), "missing");
    expectToken(inspectStyleGraphEnvelope(undefined as never), "missing");
    expectToken(inspectStyleGraphEnvelope([] as never), "missing");
    expectToken(inspectStyleGraphEnvelope(1 as never), "missing");
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: null as never,
      }),
      0,
      "non-number",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: undefined,
      }),
      0,
      "undefined",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: [] as never,
      }),
      0,
      "non-number",
    );
    expectToken(
      inspectStyleGraphEnvelope({
        ...underLimitEnvelope(),
        limits: 1 as never,
      }),
      0,
      "non-number",
    );
    expect(inspectStyleGraphEnvelope(underLimitEnvelope())).toEqual({ ok: true });
  });

  test("selected style identity domains stay selected", () => {
    const identity = readFileSync(path.join(PACKAGE_ROOT, "src/identity.ts"), "utf8");
    expect(identity).toContain("style-compile-input-v1");
    expect(identity).toContain("style-artifact-v1");
  });
});

describe("portable UTF-8 identity order", () => {
  test("UTF-16 and UTF-8 disagree on the fixture pair", () => {
    expect(UTF16_FIRST_PATH < UTF8_FIRST_PATH).toBe(true);
    expect(utf8Compare(UTF8_FIRST_PATH, UTF16_FIRST_PATH)).toBeLessThan(0);
    expect(
      [UTF16_FIRST_PATH, UTF8_FIRST_PATH].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    ).toEqual([UTF16_FIRST_PATH, UTF8_FIRST_PATH]);
    expect([UTF16_FIRST_PATH, UTF8_FIRST_PATH].sort(utf8Compare)).toEqual([
      UTF8_FIRST_PATH,
      UTF16_FIRST_PATH,
    ]);
  });

  test("candidate set frames UTF-8 bytewise order", () => {
    const utf8 = new TextEncoder();
    const tokens = [UTF16_FIRST_PATH, UTF8_FIRST_PATH, UTF16_FIRST_PATH];
    const exact = [...new Set(tokens)].sort(utf8Compare);
    expect(exact).toEqual([UTF8_FIRST_PATH, UTF16_FIRST_PATH]);
    const parts: Uint8Array[] = [];
    const pushText = (value: string) => {
      const bytes = utf8.encode(value);
      let remaining = bytes.length;
      const varint: number[] = [];
      do {
        let byte = remaining & 0x7f;
        remaining = Math.floor(remaining / 128);
        if (remaining > 0) byte |= 0x80;
        varint.push(byte);
      } while (remaining > 0);
      parts.push(Uint8Array.from(varint), bytes);
    };
    pushText("project-candidate-set-v1");
    parts.push(Uint8Array.of(2));
    for (const token of exact) pushText(token);
    const size = parts.reduce((total, part) => total + part.length, 0);
    const payload = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      payload.set(part, offset);
      offset += part.length;
    }
    const expected = hashCanonicalId("b3:", payload);
    expect(projectCandidateSetIdOf(tokens)).toBe(expected);
    expect(projectCandidateSetIdOf([...tokens].reverse())).toBe(expected);
  });

  test("compile match set, assets, and evidence frame UTF-8 order and keep numeric ties", async () => {
    const matchLeft = await compileInput({
      sourceMatchSet: [UTF16_FIRST_PATH, UTF8_FIRST_PATH],
    });
    const matchRight = await compileInput({
      sourceMatchSet: [UTF8_FIRST_PATH, UTF16_FIRST_PATH],
    });
    expect(styleCompileInputIdOf(matchLeft)).toBe(styleCompileInputIdOf(matchRight));

    const assetsLeft = [
      { logicalPath: UTF16_FIRST_PATH, contentId: B3("a"), byteLength: 4, mimeType: "image/png" },
      { logicalPath: UTF8_FIRST_PATH, contentId: B3("b"), byteLength: 8, mimeType: "image/jpeg" },
    ];
    const assetsRight = [...assetsLeft].reverse();
    expect(styleCompileInputIdOf(await compileInput({ assets: assetsLeft }))).toBe(
      styleCompileInputIdOf(await compileInput({ assets: assetsRight })),
    );
    expect(styleArtifactIdOf(artifactInput({ assets: assetsLeft }))).toBe(
      styleArtifactIdOf(artifactInput({ assets: assetsRight })),
    );

    const identity = await import("../src/identity");
    expect("styleCompileInputPayload" in identity).toBe(true);
    expect("styleArtifactPayload" in identity).toBe(true);
    expect("styleEvidencePayload" in identity).toBe(true);
    const compilePayload = (
      identity as typeof identity & {
        styleCompileInputPayload: (input: StyleCompileIdentityInput) => Uint8Array;
      }
    ).styleCompileInputPayload;
    const artifactPayload = (
      identity as typeof identity & {
        styleArtifactPayload: (input: StyleArtifactIdentityInput) => Uint8Array;
      }
    ).styleArtifactPayload;
    const evidencePayload = (
      identity as typeof identity & {
        styleEvidencePayload: (input: StyleEvidenceIdentityInput) => Uint8Array;
      }
    ).styleEvidencePayload;

    const compileBytes = compilePayload(matchLeft);
    const compileDomain = new TextEncoder().encode("style-compile-input-v1");
    let offset = 0;
    const compileDomainText = readText(compileBytes, offset);
    expect(compileDomainText.value).toBe("style-compile-input-v1");
    offset = compileDomainText.end;
    offset = readText(compileBytes, offset).end;
    offset = readText(compileBytes, offset).end;
    offset = readText(compileBytes, offset).end;
    const matchCount = readUvarint(compileBytes, offset);
    expect(matchCount.value).toBe(2);
    const firstMatch = readText(compileBytes, matchCount.end);
    const secondMatch = readText(compileBytes, firstMatch.end);
    expect([firstMatch.value, secondMatch.value]).toEqual([UTF8_FIRST_PATH, UTF16_FIRST_PATH]);
    void compileDomain;

    const artifactBytes = artifactPayload(artifactInput({ assets: assetsLeft }));
    const artifactCss = readText(artifactBytes, readText(artifactBytes, 0).end);
    const assetCount = readUvarint(artifactBytes, artifactCss.end);
    const firstAsset = readText(artifactBytes, assetCount.end);
    const firstAssetContent = readText(artifactBytes, firstAsset.end);
    const firstAssetBytes = readUvarint(artifactBytes, firstAssetContent.end);
    const firstAssetMime = readText(artifactBytes, firstAssetBytes.end);
    expect(firstAsset.value).toBe(UTF8_FIRST_PATH);
    void firstAssetMime;

    const evidenceBytes = evidencePayload(
      evidenceInput({
        paths: [UTF16_FIRST_PATH, UTF8_FIRST_PATH],
        spans: [
          { path: UTF16_FIRST_PATH, start: 20, end: 30 },
          { path: UTF8_FIRST_PATH, start: 2, end: 4 },
          { path: UTF16_FIRST_PATH, start: 10, end: 15 },
        ],
      }),
    );
    const evidenceDomain = readText(evidenceBytes, 0);
    expect(evidenceDomain.value).toBe("style-evidence-v1");
    const pathCount = readUvarint(evidenceBytes, evidenceDomain.end);
    const firstPath = readText(evidenceBytes, pathCount.end);
    const secondPath = readText(evidenceBytes, firstPath.end);
    expect([firstPath.value, secondPath.value]).toEqual([UTF8_FIRST_PATH, UTF16_FIRST_PATH]);
    const spanCount = readUvarint(evidenceBytes, secondPath.end);
    expect(spanCount.value).toBe(3);
    const span0 = readText(evidenceBytes, spanCount.end);
    const span0Start = readUvarint(evidenceBytes, span0.end);
    const span0End = readUvarint(evidenceBytes, span0Start.end);
    expect(span0.value).toBe(UTF8_FIRST_PATH);
    expect(span0Start.value).toBe(2);
    expect(span0End.value).toBe(4);
    const span1 = readText(evidenceBytes, span0End.end);
    const span1Start = readUvarint(evidenceBytes, span1.end);
    const span1End = readUvarint(evidenceBytes, span1Start.end);
    expect(span1.value).toBe(UTF16_FIRST_PATH);
    expect(span1Start.value).toBe(10);
    expect(span1End.value).toBe(15);
  });
});

describe("exported style identity hostile matrix", () => {
  const hostile = {
    toString() {
      throw new TypeError("toString");
    },
    valueOf() {
      throw new TypeError("valueOf");
    },
    toJSON() {
      throw new TypeError("toJSON");
    },
  };
  const bigintToken = 999999999999999999n;
  const symbolToken = Symbol("attacker-symbol-token");
  const attackerPath = "/tmp/app.tsx";
  const attackerId = "not-a-graph-id";
  const uppercaseId = `b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const arrayCoercedId = [`b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`];

  function compileFixture(overrides: Record<string, unknown> = {}): StyleCompileIdentityInput {
    return {
      logicalRoot: "style.css",
      graphId: B3("0"),
      candidateDiscovery: "nf",
      sourceMatchSet: ["app/main.tsx"],
      candidateSetId: B3("c"),
      assets: [
        { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "image/png" },
      ],
      catalogAuthorityId: "catalog-authority-v1",
      toolchain: {
        tailwindVersion: "4.3.2",
        tailwindIntegrity: "sha512-tailwind",
        oxideVersion: "4.3.2",
        lightningcssVersion: "1.32.0",
      },
      safetyPolicyId: "safety-v1",
      resolverPolicyId: "resolver-v1",
      optimizerPreset: "lightning-two-pass-v1",
      selectedNative: native("sha512-oxide"),
      ...overrides,
    } as unknown as StyleCompileIdentityInput;
  }

  const compileCases: ReadonlyArray<
    readonly [
      string,
      () => unknown,
      Parameters<typeof expectCompileIdentityRefusal>[1],
      Parameters<typeof expectCompileIdentityRefusal>[2],
      string,
      string,
    ]
  > = [
    [
      "compile input null",
      () => styleCompileInputIdOf(null as never),
      "invalid-structure",
      "compile-input",
      "input",
      "null",
    ],
    [
      "compile input array",
      () => styleCompileInputIdOf([] as never),
      "invalid-structure",
      "compile-input",
      "input",
      "[]",
    ],
    [
      "logicalRoot bigint",
      () => styleCompileInputIdOf(compileFixture({ logicalRoot: bigintToken })),
      "invalid-text",
      "compile-input",
      "logicalRoot",
      "999999999999999999",
    ],
    [
      "logicalRoot absolute",
      () => styleCompileInputIdOf(compileFixture({ logicalRoot: attackerPath })),
      "invalid-logical-path",
      "compile-input",
      "logicalRoot",
      attackerPath,
    ],
    [
      "graphId garbage",
      () => styleCompileInputIdOf(compileFixture({ graphId: attackerId })),
      "invalid-content-id",
      "compile-input",
      "graphId",
      attackerId,
    ],
    [
      "graphId uppercase",
      () => styleCompileInputIdOf(compileFixture({ graphId: uppercaseId })),
      "invalid-content-id",
      "compile-input",
      "graphId",
      "A".repeat(CANONICAL_DIGEST_HEX_LENGTH),
    ],
    [
      "sourceMatchSet object",
      () => styleCompileInputIdOf(compileFixture({ sourceMatchSet: {} })),
      "invalid-structure",
      "compile-input",
      "sourceMatchSet",
      "[object Object]",
    ],
    [
      "sourceMatchSet bigint",
      () => styleCompileInputIdOf(compileFixture({ sourceMatchSet: [bigintToken] })),
      "invalid-text",
      "compile-input",
      "sourceMatchSet",
      "999999999999999999",
    ],
    [
      "sourceMatchSet absolute",
      () => styleCompileInputIdOf(compileFixture({ sourceMatchSet: [attackerPath] })),
      "invalid-logical-path",
      "compile-input",
      "sourceMatchSet",
      attackerPath,
    ],
    [
      "candidateSetId array coercion",
      () => styleCompileInputIdOf(compileFixture({ candidateSetId: arrayCoercedId })),
      "invalid-content-id",
      "compile-input",
      "candidateSetId",
      "0".repeat(CANONICAL_DIGEST_HEX_LENGTH),
    ],
    [
      "assets object",
      () => styleCompileInputIdOf(compileFixture({ assets: {} })),
      "invalid-structure",
      "compile-input",
      "assets",
      "[object Object]",
    ],
    [
      "asset null",
      () => styleCompileInputIdOf(compileFixture({ assets: [null] })),
      "invalid-structure",
      "compile-input",
      "assets",
      "null",
    ],
    [
      "asset mime bigint",
      () =>
        styleCompileInputIdOf(
          compileFixture({
            assets: [
              { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: bigintToken },
            ],
          }),
        ),
      "invalid-text",
      "compile-input",
      "assets.mimeType",
      "999999999999999999",
    ],
    [
      "asset mime empty",
      () =>
        styleCompileInputIdOf(
          compileFixture({
            assets: [{ logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "" }],
          }),
        ),
      "invalid-text",
      "compile-input",
      "assets.mimeType",
      "",
    ],
    [
      "asset byteLength 2**53",
      () =>
        styleCompileInputIdOf(
          compileFixture({
            assets: [
              {
                logicalPath: "logo.png",
                contentId: B3("a"),
                byteLength: 2 ** 53,
                mimeType: "image/png",
              },
            ],
          }),
        ),
      "invalid-asset-byte-length",
      "compile-input",
      "assets.byteLength",
      "9007199254740992",
    ],
    [
      "catalogAuthority empty",
      () => styleCompileInputIdOf(compileFixture({ catalogAuthorityId: "" })),
      "invalid-text",
      "compile-input",
      "catalogAuthorityId",
      "",
    ],
    [
      "toolchain null",
      () => styleCompileInputIdOf(compileFixture({ toolchain: null })),
      "invalid-structure",
      "compile-input",
      "toolchain",
      "null",
    ],
    [
      "toolchain version bigint",
      () =>
        styleCompileInputIdOf(
          compileFixture({
            toolchain: {
              tailwindVersion: bigintToken,
              tailwindIntegrity: "sha512-tailwind",
              oxideVersion: "4.3.2",
              lightningcssVersion: "1.32.0",
            },
          }),
        ),
      "invalid-text",
      "compile-input",
      "toolchain.tailwindVersion",
      "999999999999999999",
    ],
    [
      "selectedNative null",
      () => styleCompileInputIdOf(compileFixture({ selectedNative: null })),
      "invalid-structure",
      "compile-input",
      "selectedNative",
      "null",
    ],
    [
      "wrapper null",
      () =>
        styleCompileInputIdOf(
          compileFixture({
            selectedNative: {
              ...native("sha512-oxide"),
              oxide: { ...native("sha512-oxide").oxide, wrapper: null },
            },
          }),
        ),
      "invalid-native-wrapper",
      "compile-input",
      "selectedNative.oxide.wrapper",
      "null",
    ],
    [
      "candidates object",
      () => projectCandidateSetIdOf({} as never),
      "invalid-structure",
      "compile-input",
      "candidates",
      "[object Object]",
    ],
    [
      "candidates null",
      () => projectCandidateSetIdOf(null as never),
      "invalid-structure",
      "compile-input",
      "candidates",
      "null",
    ],
    [
      "candidate bigint",
      () => projectCandidateSetIdOf([bigintToken as never]),
      "invalid-text",
      "compile-input",
      "candidates",
      "999999999999999999",
    ],
    [
      "candidate symbol",
      () => projectCandidateSetIdOf([symbolToken as never]),
      "invalid-text",
      "compile-input",
      "candidates",
      "attacker-symbol-token",
    ],
    [
      "candidate hostile",
      () => projectCandidateSetIdOf([hostile as never]),
      "invalid-text",
      "compile-input",
      "candidates",
      "toString",
    ],
    [
      "candidate empty",
      () => projectCandidateSetIdOf([""]),
      "invalid-text",
      "compile-input",
      "candidates",
      "",
    ],
    [
      "artifact input null",
      () => styleArtifactIdOf(null as never),
      "invalid-structure",
      "artifact",
      "input",
      "null",
    ],
    [
      "artifact css bigint",
      () => styleArtifactIdOf(artifactInput({ css: bigintToken as never })),
      "invalid-text",
      "artifact",
      "css",
      "999999999999999999",
    ],
    [
      "artifact css symbol",
      () => styleArtifactIdOf(artifactInput({ css: symbolToken as never })),
      "invalid-text",
      "artifact",
      "css",
      "attacker-symbol-token",
    ],
    [
      "artifact rewrite null",
      () => styleArtifactIdOf(artifactInput({ urlRewritePolicy: null as never })),
      "invalid-structure",
      "artifact",
      "urlRewritePolicy",
      "null",
    ],
    [
      "artifact rewrite empty",
      () => styleArtifactIdOf(artifactInput({ urlRewritePolicy: { version: "" } })),
      "invalid-text",
      "artifact",
      "urlRewritePolicy.version",
      "",
    ],
    [
      "artifact mime empty",
      () =>
        styleArtifactIdOf(
          artifactInput({
            assets: [{ logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "" }],
          }),
        ),
      "invalid-text",
      "artifact",
      "assets.mimeType",
      "",
    ],
    [
      "evidence input array",
      () => styleEvidenceIdOf([] as never),
      "invalid-structure",
      "evidence",
      "input",
      "[]",
    ],
    [
      "evidence paths object",
      () => styleEvidenceIdOf(evidenceInput({ paths: {} as never })),
      "invalid-structure",
      "evidence",
      "paths",
      "[object Object]",
    ],
    [
      "evidence path bigint",
      () => styleEvidenceIdOf(evidenceInput({ paths: [bigintToken as never] })),
      "invalid-text",
      "evidence",
      "paths",
      "999999999999999999",
    ],
    [
      "evidence path absolute",
      () => styleEvidenceIdOf(evidenceInput({ paths: [attackerPath] })),
      "invalid-logical-path",
      "evidence",
      "paths",
      attackerPath,
    ],
    [
      "evidence spans null",
      () => styleEvidenceIdOf(evidenceInput({ spans: null as never })),
      "invalid-structure",
      "evidence",
      "spans",
      "null",
    ],
    [
      "evidence span null",
      () => styleEvidenceIdOf(evidenceInput({ spans: [null as never] })),
      "invalid-structure",
      "evidence",
      "spans",
      "null",
    ],
    [
      "evidence span path bigint",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            spans: [{ path: bigintToken as never, start: 0, end: 1 }],
          }),
        ),
      "invalid-text",
      "evidence",
      "spans.path",
      "999999999999999999",
    ],
    [
      "evidence empty chain",
      () => styleEvidenceIdOf(evidenceInput({ importChains: [[]] })),
      "invalid-structure",
      "evidence",
      "importChains",
      "",
    ],
    [
      "evidence chain not array",
      () => styleEvidenceIdOf(evidenceInput({ importChains: ["style.css" as never] })),
      "invalid-structure",
      "evidence",
      "importChains",
      "style.css",
    ],
    [
      "evidence chain absolute",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            importChains: [[attackerPath]],
          }),
        ),
      "invalid-logical-path",
      "evidence",
      "importChains.entry",
      attackerPath,
    ],
    [
      "evidence nf occurrence empty",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            nfSites: [{ candidate: "flex", occurrencePath: "", modulePath: "app/main.tsx" }],
          }),
        ),
      "invalid-text",
      "evidence",
      "nfSites.occurrencePath",
      "",
    ],
    [
      "evidence oxide candidate bigint",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            oxideSites: [
              { logicalPath: "app/main.tsx", candidate: bigintToken as never, utf16Offset: 0 },
            ],
          }),
        ),
      "invalid-text",
      "evidence",
      "oxideSites.candidate",
      "999999999999999999",
    ],
    [
      "evidence oxide path absolute",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            oxideSites: [{ logicalPath: attackerPath, candidate: "flex", utf16Offset: 0 }],
          }),
        ),
      "invalid-logical-path",
      "evidence",
      "oxideSites.logicalPath",
      attackerPath,
    ],
    [
      "evidence nf modulePath absolute",
      () =>
        styleEvidenceIdOf(
          evidenceInput({
            nfSites: [{ candidate: "flex", occurrencePath: "0.2.0", modulePath: attackerPath }],
          }),
        ),
      "invalid-logical-path",
      "evidence",
      "nfSites.modulePath",
      attackerPath,
    ],
    [
      "evidence sourceMap empty",
      () => styleEvidenceIdOf(evidenceInput({ sourceMaps: [""] })),
      "invalid-text",
      "evidence",
      "sourceMaps",
      "",
    ],
  ];

  test.each(compileCases)(
    "%s refuses as coded KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    (_label, run, reason, phase, field, attacker) => {
      expectCompileIdentityRefusal(
        run,
        reason,
        phase,
        attacker === "" ? undefined : attacker,
        field,
      );
    },
  );

  test("payload and id share compile/artifact/evidence refusals", () => {
    const badCompile = compileFixture({ logicalRoot: bigintToken });
    expectCompileIdentityRefusal(
      () => styleCompileInputPayload(badCompile),
      "invalid-text",
      "compile-input",
      "999999999999999999",
      "logicalRoot",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(badCompile),
      "invalid-text",
      "compile-input",
      "999999999999999999",
      "logicalRoot",
    );
    const emptyCss = artifactInput({ css: "" });
    expect(styleArtifactIdOf(emptyCss)).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expect(Buffer.from(styleArtifactPayload(emptyCss)).length).toBeGreaterThan(0);
    const badArtifact = artifactInput({ css: bigintToken as never });
    expectCompileIdentityRefusal(
      () => styleArtifactPayload(badArtifact),
      "invalid-text",
      "artifact",
      "999999999999999999",
      "css",
    );
    expectCompileIdentityRefusal(
      () => styleArtifactIdOf(badArtifact),
      "invalid-text",
      "artifact",
      "999999999999999999",
      "css",
    );
    const badEvidence = evidenceInput({ paths: [attackerPath] });
    expectCompileIdentityRefusal(
      () => styleEvidencePayload(badEvidence),
      "invalid-logical-path",
      "evidence",
      attackerPath,
      "paths",
    );
    expectCompileIdentityRefusal(
      () => styleEvidenceIdOf(badEvidence),
      "invalid-logical-path",
      "evidence",
      attackerPath,
      "paths",
    );
  });

  test("bigint mime and candidate tokens do not alias string 1 / flex", async () => {
    const mimeOne = compileFixture({
      assets: [{ logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: "1" }],
    });
    const mimeNumber = compileFixture({
      assets: [
        { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: 123 as never },
      ],
    });
    expect(styleCompileInputIdOf(mimeOne)).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
    expectCompileIdentityRefusal(
      () =>
        styleCompileInputIdOf(
          compileFixture({
            assets: [
              { logicalPath: "logo.png", contentId: B3("a"), byteLength: 4, mimeType: 1n as never },
            ],
          }),
        ),
      "invalid-text",
      "compile-input",
      undefined,
      "assets.mimeType",
    );
    expectCompileIdentityRefusal(
      () => styleCompileInputIdOf(mimeNumber),
      "invalid-text",
      "compile-input",
      "123",
      "assets.mimeType",
    );
    const flexId = projectCandidateSetIdOf(["flex"]);
    expectCompileIdentityRefusal(
      () => projectCandidateSetIdOf([1n as never]),
      "invalid-text",
      "compile-input",
      undefined,
      "candidates",
    );
    expectCompileIdentityRefusal(
      () => projectCandidateSetIdOf([{ toString: () => "flex" } as never]),
      "invalid-text",
      "compile-input",
      "flex",
      "candidates",
    );
    expect(projectCandidateSetIdOf(["flex", "flex"])).toBe(flexId);
    expect(projectCandidateSetIdOf(["\uE000", "\u{10000}"])).toBe(
      projectCandidateSetIdOf(["\u{10000}", "\uE000"]),
    );
  });
});
