import {
  CANONICAL_DIGEST_BYTES,
  CANONICAL_DIGEST_HEX_LENGTH,
  HASH_BYTES,
  idToDigest,
} from "@karst/crypto";
import { Element } from "@karst/nf-core/nodes";
import { describe, expect, test } from "vitest";

import { printModule } from "../src/print";
import { normalizeProjectModules, projectIdOf } from "../src/project";
import { normalizeProject } from "../src/styled-project";
import { styledProjectIdPayload } from "../src/styled-project-hash";
import { NormalizeError } from "../src/proto";
import {
  UNSELECTED_CANDIDATE_DISCOVERY,
  asCandidateDiscoveryMode,
  asProjectCandidateSetId,
  asStyleDependencyGraphId,
  canonicalStyleDependencyGraph,
  styleDependencyGraphIdOf,
  styleDependencyGraphPayload,
  StyleDependencyError,
  StyleDependencyGraphError,
  type StyleDependencyKind,
  type StyleDependencySourceDraft,
  type StyleInputTrustClass,
  type StyleResolutionKind,
} from "../src/style-dependency";
import { projectInput, STANDARD_TEST_STYLESHEET } from "./support/project-input";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const WORKSPACE_PROVENANCE = {
  origin: "session",
  generationTier: "workspace-author",
} as const;

function moduleWithClasses(classes: string) {
  return [{ path: "app/main.tsx", source: `const root = <div className="${classes}" />;` }];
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

function walkStyleDependencyGraphPayload(bytes: Uint8Array): {
  readonly sources: readonly {
    readonly logicalPath: string;
    readonly contentId: string;
    readonly kind: string;
    readonly trustClass: string;
    readonly resolutionKind: string;
    readonly byteLength: number;
    readonly mimeType: string;
  }[];
  readonly edges: readonly {
    readonly importer: string;
    readonly logicalPath: string;
    readonly resolutionKind: string;
  }[];
  readonly remaining: number;
} {
  const domain = new TextEncoder().encode("style-dependency-graph-v1");
  expect(bytes.subarray(0, domain.length)).toEqual(domain);
  expect(bytes[domain.length]).toBe(0);
  let offset = domain.length + 1;
  const sourceCount = readUvarint(bytes, offset);
  offset = sourceCount.end;
  const sources = [];
  for (let index = 0; index < sourceCount.value; index += 1) {
    const arity = readUvarint(bytes, offset);
    expect(arity.value).toBe(7);
    const logicalPath = readText(bytes, arity.end);
    const digestEnd = logicalPath.end + HASH_BYTES;
    const contentId = `b3:${Buffer.from(bytes.subarray(logicalPath.end, digestEnd)).toString("hex")}`;
    const kind = readText(bytes, digestEnd);
    const trustClass = readText(bytes, kind.end);
    const resolutionKind = readText(bytes, trustClass.end);
    const byteLength = readUvarint(bytes, resolutionKind.end);
    const mimeType = readText(bytes, byteLength.end);
    offset = mimeType.end;
    sources.push({
      logicalPath: logicalPath.value,
      contentId,
      kind: kind.value,
      trustClass: trustClass.value,
      resolutionKind: resolutionKind.value,
      byteLength: byteLength.value,
      mimeType: mimeType.value,
    });
  }
  const edgeCount = readUvarint(bytes, offset);
  offset = edgeCount.end;
  const edges = [];
  for (let index = 0; index < edgeCount.value; index += 1) {
    const arity = readUvarint(bytes, offset);
    expect(arity.value).toBe(3);
    const importer = readText(bytes, arity.end);
    const logicalPath = readText(bytes, importer.end);
    const resolutionKind = readText(bytes, logicalPath.end);
    offset = resolutionKind.end;
    edges.push({
      importer: importer.value,
      logicalPath: logicalPath.value,
      resolutionKind: resolutionKind.value,
    });
  }
  return { sources, edges, remaining: bytes.length - offset };
}

describe("staged stylesheet project normal form", () => {
  test("project identity tracks stylesheetId when stylesheet NF also changes", async () => {
    const changed = {
      ...STANDARD_TEST_STYLESHEET,
      stylesheetId: `b3:${"4".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      nf: {
        ...STANDARD_TEST_STYLESHEET.nf,
        nodes: [
          ...STANDARD_TEST_STYLESHEET.nf.nodes,
          {
            kind: "at-rule" as const,
            name: "theme",
            params: [],
            nodes: [
              {
                kind: "declaration" as const,
                property: "--color-accent",
                value: "red",
                important: false,
              },
            ],
          },
        ],
      },
    };
    const [before, after] = await Promise.all([
      normalizeProject(projectInput(moduleWithClasses("p-4")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
      normalizeProject(projectInput(moduleWithClasses("p-4"), changed), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);

    expect(after.stylesheet.stylesheetId).not.toBe(before.stylesheet.stylesheetId);
    expect(after.projectId).not.toBe(before.projectId);
  });

  test("project identity tracks stylesheetId when resolved imports also change", async () => {
    const changed = {
      ...STANDARD_TEST_STYLESHEET,
      stylesheetId: `b3:${"5".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const,
      imports: STANDARD_TEST_STYLESHEET.imports.map((item, index) =>
        index === 1
          ? { ...item, contentId: `b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const }
          : item,
      ),
    };
    const [before, after] = await Promise.all([
      normalizeProject(projectInput(moduleWithClasses("p-4")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
      normalizeProject(projectInput(moduleWithClasses("p-4"), changed), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);

    expect(after.stylesheet.stylesheetId).not.toBe(before.stylesheet.stylesheetId);
    expect(after.projectId).not.toBe(before.projectId);
  });

  test("accepted formatting bytes round-trip while a fixed stylesheetId preserves identity", async () => {
    const formattedSource = `/* project theme */
@import "tailwindcss";

@theme { --spacing-gutter : calc(var(--spacing) * 4); }
`;
    const formatted = {
      ...STANDARD_TEST_STYLESHEET,
      acceptedSource: formattedSource,
      provenance: { sourceLength: formattedSource.length, entries: [] },
    };
    const [before, after] = await Promise.all([
      normalizeProject(projectInput(moduleWithClasses("p-4")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
      normalizeProject(projectInput(moduleWithClasses("p-4"), formatted), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);

    expect(after.projectId).toBe(before.projectId);
    expect(after.stylesheet.acceptedSource).toBe(formattedSource);
  });

  test("graph identity treats the engine-minted stylesheetId as opaque", async () => {
    const drifted = {
      ...STANDARD_TEST_STYLESHEET,
      nf: { ...STANDARD_TEST_STYLESHEET.nf, nodes: [] },
      imports: [],
    };
    const [before, after] = await Promise.all([
      normalizeProject(projectInput(moduleWithClasses("p-4")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
      normalizeProject(projectInput(moduleWithClasses("p-4"), drifted), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);

    expect(after.stylesheet.stylesheetId).toBe(before.stylesheet.stylesheetId);
    expect(after.projectId).toBe(before.projectId);
  });

  test("authored class order remains identity-bearing in the staged path", async () => {
    const [ordered, reordered] = await Promise.all([
      normalizeProject(projectInput(moduleWithClasses("flex p-4")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
      normalizeProject(projectInput(moduleWithClasses("p-4 flex")), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);

    expect(ordered.files[0]!.nf.id).not.toBe(reordered.files[0]!.nf.id);
    expect(ordered.projectId).not.toBe(reordered.projectId);
  });

  test("duplicate conflicts survive staged print and DOM input unchanged", async () => {
    const project = await normalizeProject(projectInput(moduleWithClasses("p-2 p-4")), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...WORKSPACE_PROVENANCE,
    });

    expect(
      printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain('class="p-2 p-4"');
    const element = project.files[0]!.nf.children[0]!.children[2]!;
    if (!Element.is(element)) throw new Error(`expected an Element, got ${element.kind}`);
    const attr = Element.attrs(element)[0]!;
    expect(attr.kind).toBe("Attr");
    expect(attr.children[0]?.atoms[0]).toBe("p-2 p-4");
  });

  test("staged normalization does not invoke the legacy utility subset parser", async () => {
    const project = await normalizeProject(
      projectInput(moduleWithClasses("future-plugin-class p-4 future-plugin-class")),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...WORKSPACE_PROVENANCE },
    );

    expect(
      printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain('class="future-plugin-class p-4 future-plugin-class"');
  });

  test("normalizeProject is the promoted contract: normalized input in, styled project out", async () => {
    const project = await normalizeProject(projectInput(moduleWithClasses("flex p-4")), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      ...WORKSPACE_PROVENANCE,
    });

    expect(project.stylesheet.stylesheetId).toBe(STANDARD_TEST_STYLESHEET.stylesheetId);
    expect(project.projectId).toMatch(new RegExp(`^prj_[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(project.candidateHarvest).toBeDefined();
    // The promoted contract preserves class values while canonicalizing the
    // input-only className attribute alias.
    expect(project).not.toHaveProperty("classDegrades");
    expect(
      printModule(project.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain('class="flex p-4"');
  });

  test("the deleted bare-ProjectSource entry leaves no second public normalization", async () => {
    const graph: Record<string, unknown> = await import("../src/index");

    expect(typeof graph.normalizeProject).toBe("function");
    expect(graph.normalizeStyledProject).toBeUndefined();
    // The module lane is a layer under the project contract, not a second one:
    // it cannot accept a NormalizedProjectInput and never returns a projectId.
    const modules = await normalizeProjectModules(moduleWithClasses("flex p-4"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    expect(modules).not.toHaveProperty("projectId");
    expect(modules).not.toHaveProperty("stylesheet");
  });

  test("the module lane preserves class value order while canonicalizing the alias", async () => {
    const [ordered, reordered] = await Promise.all([
      normalizeProjectModules(moduleWithClasses("flex p-4"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
      normalizeProjectModules(moduleWithClasses("p-4 flex"), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ]);

    expect(ordered.files[0]!.nf.id).not.toBe(reordered.files[0]!.nf.id);
    expect(
      printModule(ordered.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain('class="flex p-4"');
    expect(
      printModule(reordered.files[0]!.nf, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
    ).toContain('class="p-4 flex"');
  });

  test("the project payload frames module pairs and the stylesheet triple", async () => {
    const project = await normalizeProject(
      projectInput([
        { path: "z/last.tsx", source: "const z = 1;" },
        { path: "a/first.tsx", source: "const a = 1;" },
      ]),
      { catalogRecords: EMPTY_CATALOG_RECORDS, ...WORKSPACE_PROVENANCE },
    );
    const payload = styledProjectIdPayload(
      project.files.map((file) => [file.path, file.nf.id] as const),
      project.stylesheet.stylesheetId,
    );
    const domain = new TextEncoder().encode("styled-project-v1");
    expect(payload.subarray(0, domain.length)).toEqual(domain);
    expect(payload[domain.length]).toBe(0);
    let offset = domain.length + 1;
    const count = readUvarint(payload, offset);
    expect(count.value).toBe(project.files.length + 1);
    offset = count.end;
    for (const file of project.files) {
      const arity = readUvarint(payload, offset);
      expect(arity.value).toBe(2);
      const path = readText(payload, arity.end);
      expect(path.value).toBe(file.path);
      expect(payload.subarray(path.end, path.end + CANONICAL_DIGEST_BYTES)).toEqual(
        idToDigest(file.nf.id),
      );
      offset = path.end + CANONICAL_DIGEST_BYTES;
    }
    const stylesheetArity = readUvarint(payload, offset);
    expect(stylesheetArity.value).toBe(3);
    const label = readText(payload, stylesheetArity.end);
    expect(label.value).toBe("stylesheet");
    const path = readText(payload, label.end);
    expect(path.value).toBe("style.css");
    expect(payload.subarray(path.end, path.end + CANONICAL_DIGEST_BYTES)).toEqual(
      idToDigest(project.stylesheet.stylesheetId),
    );
    expect(path.end + CANONICAL_DIGEST_BYTES).toBe(payload.length);
  });

  test("styled identity cannot silently equal the module-lane project id", async () => {
    const modules = moduleWithClasses("p-4");
    const [moduleOnly, styled] = await Promise.all([
      normalizeProjectModules(modules, { catalogRecords: EMPTY_CATALOG_RECORDS }),
      normalizeProject(projectInput(modules), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
        ...WORKSPACE_PROVENANCE,
      }),
    ]);
    expect(styled.projectId).not.toBe(await projectIdOf(moduleOnly));
  });
});

const B3 = (digit: string) => `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;

function draft(
  logicalPath: string,
  overrides: Partial<StyleDependencySourceDraft> = {},
): StyleDependencySourceDraft {
  return {
    logicalPath,
    contentId: B3("1"),
    byteLength: 12,
    kind: "css",
    trustClass: "open-workspace",
    resolutionKind: "project-relative",
    ...overrides,
  };
}

function errorSurface(error: unknown): string {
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

function expectStyleClosedEnumRefusal(
  run: () => unknown,
  reason:
    | "invalid-style-dependency-kind"
    | "invalid-style-resolution-kind"
    | "invalid-style-trust-class",
  attacker: string,
): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(NormalizeError);
  expect(thrown).toEqual(
    expect.objectContaining({
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      reason,
      repair: { id: "report-system-fault" },
    }),
  );
  expect(errorSurface(thrown)).not.toContain(attacker);
}

function expectStyleGraphCodedRefusal(
  run: () => unknown,
  reason:
    | "invalid-logical-path"
    | "invalid-content-id"
    | "invalid-byte-length"
    | "invalid-structure"
    | "invalid-text"
    | "duplicate-logical-path"
    | "invalid-style-dependency-graph-id"
    | "invalid-project-candidate-set-id",
  attacker?: string,
  field?: string,
): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(NormalizeError);
  expect(thrown).toBeInstanceOf(StyleDependencyGraphError);
  expect(thrown).not.toBeInstanceOf(RangeError);
  expect(thrown).not.toBeInstanceOf(TypeError);
  expect(thrown).toEqual(
    expect.objectContaining({
      name: "StyleDependencyGraphError",
      code: "KST_INTERNAL_FAULT",
      fault: "system",
      reason,
      repair: { id: "report-system-fault" },
      ...(field === undefined ? {} : { field }),
    }),
  );
  const surface = errorSurface(thrown);
  expect(surface).not.toMatch(
    /KST_STYLE_PATH_ESCAPE|KST_STYLE_TRUST_CLASS_MISSING|KST_STYLE_TRUST_CLASS_CONFLICT/,
  );
  expect(() =>
    JSON.stringify({
      message: (thrown as Error).message,
      name: (thrown as Error).name,
      code: (thrown as { code: unknown }).code,
      fault: (thrown as { fault: unknown }).fault,
      reason: (thrown as { reason: unknown }).reason,
      field: (thrown as { field?: unknown }).field,
      repair: (thrown as { repair: unknown }).repair,
    }),
  ).not.toThrow();
  if (attacker !== undefined) expect(surface).not.toContain(attacker);
}

describe("style style dependency graph", () => {
  test("the empty graph has a stable canonical identity", async () => {
    const [first, second] = await Promise.all([
      styleDependencyGraphIdOf([]),
      styleDependencyGraphIdOf([]),
    ]);
    expect(first).toBe(second);
    expect(first).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    const payload = styleDependencyGraphPayload([]);
    expect(new TextDecoder().decode(payload)).toContain("style-dependency-graph-v1");
    expect(payload.subarray(0, "style-dependency-graph-v1".length)).toEqual(
      new TextEncoder().encode("style-dependency-graph-v1"),
    );
  });

  test("host absolute path, cwd, and directory order are not identity-bearing", async () => {
    const cwd = process.cwd();
    const withHost = [
      { ...draft("b/theme.css"), hostPath: `${cwd}/b/theme.css`, hostRoot: cwd },
      { ...draft("a/base.css"), hostPath: "/tmp/a/base.css" },
    ];
    const reordered = [withHost[1]!, withHost[0]!];
    const payload = styleDependencyGraphPayload(withHost);
    const text = new TextDecoder().decode(payload);
    expect(text).not.toContain(cwd);
    expect(text).not.toContain("/tmp/");
    expect(text).not.toContain("hostPath");
    expect(text).not.toContain("hostRoot");
    expect(await styleDependencyGraphIdOf(withHost)).toBe(
      await styleDependencyGraphIdOf(reordered),
    );
  });

  test("duplicate logical paths refuse when source metadata conflicts", () => {
    expect(() =>
      canonicalStyleDependencyGraph([
        draft("theme.css"),
        draft("theme.css", { contentId: B3("2") }),
      ]),
    ).toThrowError(
      expect.objectContaining({
        name: "StyleDependencyGraphError",
        reason: "duplicate-logical-path",
      }),
    );
  });

  test("a diamond of two importers of one identical source is canonical", async () => {
    const fromCaptureA = [
      draft("a.css"),
      draft("b.css"),
      draft("shared.css", { importer: "a.css" }),
      draft("shared.css", { importer: "b.css" }),
    ];
    const fromCaptureB = [
      draft("shared.css", { importer: "b.css" }),
      draft("b.css"),
      draft("shared.css", { importer: "a.css" }),
      draft("a.css"),
    ];
    const graph = canonicalStyleDependencyGraph(fromCaptureA);
    expect(graph.sources.map((source) => source.logicalPath)).toEqual([
      "a.css",
      "b.css",
      "shared.css",
    ]);
    expect(graph.sources.every((source) => !("importer" in source))).toBe(true);
    expect(graph.edges).toEqual([
      { importer: "a.css", logicalPath: "shared.css", resolutionKind: "project-relative" },
      { importer: "b.css", logicalPath: "shared.css", resolutionKind: "project-relative" },
    ]);
    expect(await styleDependencyGraphIdOf(fromCaptureA)).toBe(
      await styleDependencyGraphIdOf(fromCaptureB),
    );
  });

  test("identical source recapture at one path merges; conflicting metadata refuses", () => {
    const merged = canonicalStyleDependencyGraph([draft("theme.css"), draft("theme.css")]);
    expect(merged.sources).toHaveLength(1);
    expect(merged.edges).toEqual([]);
    expect(() =>
      canonicalStyleDependencyGraph([
        draft("shared.css", { contentId: B3("1"), importer: "a.css" }),
        draft("shared.css", { contentId: B3("2"), importer: "b.css" }),
      ]),
    ).toThrowError(
      expect.objectContaining({
        reason: "duplicate-logical-path",
      }),
    );
  });

  test("graph payload tuples are arity-truthful and fully consumed by a decode walk", () => {
    const drafts = [
      draft("b.css"),
      draft("a.css"),
      draft("shared.css", { importer: "b.css", mimeType: "text/css" }),
      draft("shared.css", { importer: "a.css", mimeType: "text/css" }),
    ];
    const walked = walkStyleDependencyGraphPayload(styleDependencyGraphPayload(drafts));
    expect(walked.remaining).toBe(0);
    expect(walked.sources).toEqual([
      {
        logicalPath: "a.css",
        contentId: B3("1"),
        kind: "css",
        trustClass: "open-workspace",
        resolutionKind: "project-relative",
        byteLength: 12,
        mimeType: "",
      },
      {
        logicalPath: "b.css",
        contentId: B3("1"),
        kind: "css",
        trustClass: "open-workspace",
        resolutionKind: "project-relative",
        byteLength: 12,
        mimeType: "",
      },
      {
        logicalPath: "shared.css",
        contentId: B3("1"),
        kind: "css",
        trustClass: "open-workspace",
        resolutionKind: "project-relative",
        byteLength: 12,
        mimeType: "text/css",
      },
    ]);
    expect(walked.edges).toEqual([
      { importer: "a.css", logicalPath: "shared.css", resolutionKind: "project-relative" },
      { importer: "b.css", logicalPath: "shared.css", resolutionKind: "project-relative" },
    ]);
    const empty = walkStyleDependencyGraphPayload(styleDependencyGraphPayload([]));
    expect(empty).toEqual({ sources: [], edges: [], remaining: 0 });
  });

  test("unknown kind, resolutionKind, and trust class refuse before hashing", async () => {
    expectStyleClosedEnumRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("theme.css", { kind: "javascript" as StyleDependencyKind }),
        ]),
      "invalid-style-dependency-kind",
      "javascript",
    );
    expectStyleClosedEnumRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("theme.css", { resolutionKind: "npm" as StyleResolutionKind }),
        ]),
      "invalid-style-resolution-kind",
      "npm",
    );
    expectStyleClosedEnumRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("theme.css", { trustClass: "public" as StyleInputTrustClass }),
        ]),
      "invalid-style-trust-class",
      "public",
    );
    await expect(
      styleDependencyGraphIdOf([draft("theme.css", { kind: "javascript" as StyleDependencyKind })]),
    ).rejects.toEqual(
      expect.objectContaining({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        reason: "invalid-style-dependency-kind",
        repair: { id: "report-system-fault" },
      }),
    );
    try {
      await styleDependencyGraphIdOf([
        draft("theme.css", { kind: "javascript" as StyleDependencyKind }),
      ]);
      expect.fail("expected KST_INTERNAL_FAULT before hashing");
    } catch (error) {
      expect(errorSurface(error)).not.toContain("javascript");
    }
  });

  test("invalid path, content id, and byteLength refuse as coded KST_INTERNAL_FAULT without leaking values", () => {
    const badPath = "/tmp/not-portable.css";
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft(badPath)]),
      "invalid-logical-path",
      badPath,
    );
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft("theme.css", { importer: badPath })]),
      "invalid-logical-path",
      badPath,
    );
    const badContentId = "sha256:not-a-b3-digest";
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft("theme.css", { contentId: badContentId })]),
      "invalid-content-id",
      badContentId,
    );
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft("theme.css", { byteLength: Number.NaN })]),
      "invalid-byte-length",
      "NaN",
    );
    expectStyleGraphCodedRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("theme.css", { byteLength: Number.POSITIVE_INFINITY }),
        ]),
      "invalid-byte-length",
      "Infinity",
    );
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft("theme.css", { byteLength: -1 })]),
      "invalid-byte-length",
      "-1",
    );
    expectStyleGraphCodedRefusal(
      () => canonicalStyleDependencyGraph([draft("theme.css", { byteLength: 1.5 })]),
      "invalid-byte-length",
      "1.5",
    );
  });

  test("conflicting same-path metadata is duplicate-logical-path KST_INTERNAL_FAULT, including mixed resolution/trust", () => {
    expectStyleGraphCodedRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("theme.css"),
          draft("theme.css", { contentId: B3("2") }),
        ]),
      "duplicate-logical-path",
    );
    expectStyleGraphCodedRefusal(
      () =>
        canonicalStyleDependencyGraph([
          draft("shared.css", { resolutionKind: "project-relative", trustClass: "open-workspace" }),
          draft("shared.css", { resolutionKind: "catalog", trustClass: "catalog-owned" }),
        ]),
      "duplicate-logical-path",
    );
    const merged = canonicalStyleDependencyGraph([draft("theme.css"), draft("theme.css")]);
    expect(merged.sources).toHaveLength(1);
  });

  test("graph sources and edges frame UTF-8 bytewise order, not JS UTF-16", () => {
    const utf16First = "\u{10000}.css";
    const utf8First = "\uE000.css";
    expect(utf16First < utf8First).toBe(true);
    const utf16FirstByte = new TextEncoder().encode(utf16First)[0]!;
    const utf8FirstByte = new TextEncoder().encode(utf8First)[0]!;
    expect(utf8FirstByte).toBeLessThan(utf16FirstByte);
    const walked = walkStyleDependencyGraphPayload(
      styleDependencyGraphPayload([
        draft(utf16First, { importer: utf16First }),
        draft(utf8First, { importer: utf8First }),
      ]),
    );
    expect(walked.remaining).toBe(0);
    expect(walked.sources.map((source) => source.logicalPath)).toEqual([utf8First, utf16First]);
    expect(walked.edges.map((edge) => edge.importer)).toEqual([utf8First, utf16First]);
  });

  test("missing trust class refuses KST_STYLE_TRUST_CLASS_MISSING and is never inferred", () => {
    const catalogPath = "catalog/theme.css";
    expect(() =>
      canonicalStyleDependencyGraph([
        draft(catalogPath, { trustClass: undefined, resolutionKind: "catalog" }),
      ]),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_STYLE_TRUST_CLASS_MISSING",
        fault: "system",
        repair: expect.objectContaining({
          id: "classify-style-trust",
          params: { logicalPath: catalogPath },
        }),
      }),
    );
  });

  test("contradictory trust class vs admitting resolution refuses KST_STYLE_TRUST_CLASS_CONFLICT", () => {
    expect(() =>
      canonicalStyleDependencyGraph([
        draft("theme.css", { trustClass: "catalog-owned", resolutionKind: "project-relative" }),
      ]),
    ).toThrowError(
      expect.objectContaining({
        code: "KST_STYLE_TRUST_CLASS_CONFLICT",
        fault: "system",
        repair: expect.objectContaining({
          id: "reconcile-style-trust",
          params: expect.objectContaining({
            logicalPath: "theme.css",
            claimed: "catalog-owned",
            recorded: "open-workspace",
          }),
        }),
      }),
    );
  });

  test("only nf and tailwind-scanner are valid modes; unselected fixtures stay nf", () => {
    expect(UNSELECTED_CANDIDATE_DISCOVERY).toBe("nf");
    expect(asCandidateDiscoveryMode("nf")).toBe("nf");
    expect(asCandidateDiscoveryMode("tailwind-scanner")).toBe("tailwind-scanner");
    expect(() => asCandidateDiscoveryMode("union")).toThrowError(
      expect.objectContaining({
        code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
        repair: expect.objectContaining({ id: "refresh-candidate-discovery" }),
      }),
    );
    expect(() => asCandidateDiscoveryMode("styleProfile")).toThrowError(
      expect.objectContaining({
        code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
      }),
    );
  });

  test("invalid candidateDiscovery uses a fixed KST_CANDIDATE_DISCOVERY_MODE_INVALID message and JSON-safe snapshot", () => {
    const FIXED = "candidateDiscovery names an invalid mode";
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
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      ["union", "union"],
      [null, "<null>"],
      [1n, "<bigint>"],
      [1, "<number>"],
      [hostile, "<object>"],
      [undefined, "<undefined>"],
      [true, "<boolean>"],
    ];
    for (const [value, snapshot] of cases) {
      let thrown: unknown;
      try {
        asCandidateDiscoveryMode(value);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(StyleDependencyError);
      expect(thrown).not.toBeInstanceOf(TypeError);
      expect(thrown).not.toBeInstanceOf(RangeError);
      expect(thrown).toEqual(
        expect.objectContaining({
          code: "KST_CANDIDATE_DISCOVERY_MODE_INVALID",
          fault: "system",
          message: `KST_CANDIDATE_DISCOVERY_MODE_INVALID: ${FIXED}`,
          repair: {
            id: "refresh-candidate-discovery",
            params: { tool: "candidateDiscovery", snapshot },
          },
        }),
      );
      const err = thrown as StyleDependencyError;
      expect(() => JSON.parse(JSON.stringify(err.repair))).not.toThrow();
      expect(JSON.parse(JSON.stringify(err.repair))).toEqual({
        id: "refresh-candidate-discovery",
        params: { tool: "candidateDiscovery", snapshot },
      });
    }
  });

  test("graph and candidate id lexical doors refuse as KST_INTERNAL_FAULT without RangeError or raw values", () => {
    const garbage = "not-an-id";
    const projectWire = `prj_${"a".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
    expectStyleGraphCodedRefusal(
      () => asStyleDependencyGraphId(garbage),
      "invalid-style-dependency-graph-id",
      garbage,
    );
    expectStyleGraphCodedRefusal(
      () => asStyleDependencyGraphId(projectWire),
      "invalid-style-dependency-graph-id",
      projectWire,
    );
    expectStyleGraphCodedRefusal(
      () => asStyleDependencyGraphId(1n),
      "invalid-style-dependency-graph-id",
    );
    expectStyleGraphCodedRefusal(
      () => asProjectCandidateSetId(garbage),
      "invalid-project-candidate-set-id",
      garbage,
    );
    expectStyleGraphCodedRefusal(
      () => asProjectCandidateSetId(projectWire),
      "invalid-project-candidate-set-id",
      projectWire,
    );
    expectStyleGraphCodedRefusal(
      () =>
        asProjectCandidateSetId({
          toString() {
            return garbage;
          },
        }),
      "invalid-project-candidate-set-id",
      garbage,
    );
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
  const attackerPath = "/tmp/not-portable.css";
  const uppercaseId = `b3:${"A".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
  const arrayCoercedId = [`b3:${"0".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`];
  const bigintToken = 999999999999999999n;
  const symbolToken = Symbol("attacker-symbol-token");

  const graphCases: ReadonlyArray<
    readonly [
      string,
      () => unknown,
      (
        | "invalid-structure"
        | "invalid-text"
        | "invalid-logical-path"
        | "invalid-content-id"
        | "invalid-byte-length"
        | "invalid-style-dependency-graph-id"
        | "invalid-project-candidate-set-id"
      ),
      string,
      string,
    ]
  > = [
    [
      "graph drafts object",
      () => canonicalStyleDependencyGraph({} as never),
      "invalid-structure",
      "drafts",
      "[object Object]",
    ],
    [
      "graph drafts null",
      () => canonicalStyleDependencyGraph(null as never),
      "invalid-structure",
      "drafts",
      "null",
    ],
    [
      "graph draft null",
      () => canonicalStyleDependencyGraph([null as never]),
      "invalid-structure",
      "drafts",
      "null",
    ],
    [
      "graph draft array",
      () => canonicalStyleDependencyGraph([[] as never]),
      "invalid-structure",
      "drafts",
      "[]",
    ],
    [
      "graph path bigint",
      () => canonicalStyleDependencyGraph([draft(bigintToken as never)]),
      "invalid-text",
      "logicalPath",
      "999999999999999999",
    ],
    [
      "graph path symbol",
      () => canonicalStyleDependencyGraph([draft(symbolToken as never)]),
      "invalid-text",
      "logicalPath",
      "attacker-symbol-token",
    ],
    [
      "graph path hostile",
      () => canonicalStyleDependencyGraph([draft(hostile as never)]),
      "invalid-text",
      "logicalPath",
      "toString",
    ],
    [
      "graph path absolute",
      () => canonicalStyleDependencyGraph([draft(attackerPath)]),
      "invalid-logical-path",
      "logicalPath",
      attackerPath,
    ],
    [
      "graph importer absolute",
      () => canonicalStyleDependencyGraph([draft("theme.css", { importer: attackerPath })]),
      "invalid-logical-path",
      "importer",
      attackerPath,
    ],
    [
      "graph contentId array coercion",
      () =>
        canonicalStyleDependencyGraph([draft("theme.css", { contentId: arrayCoercedId as never })]),
      "invalid-content-id",
      "contentId",
      "0".repeat(CANONICAL_DIGEST_HEX_LENGTH),
    ],
    [
      "graph contentId uppercase",
      () => canonicalStyleDependencyGraph([draft("theme.css", { contentId: uppercaseId })]),
      "invalid-content-id",
      "contentId",
      "A".repeat(CANONICAL_DIGEST_HEX_LENGTH),
    ],
    [
      "graph contentId symbol",
      () =>
        canonicalStyleDependencyGraph([draft("theme.css", { contentId: symbolToken as never })]),
      "invalid-content-id",
      "contentId",
      "attacker-symbol-token",
    ],
    [
      "graph byteLength 2**53",
      () => canonicalStyleDependencyGraph([draft("theme.css", { byteLength: 2 ** 53 })]),
      "invalid-byte-length",
      "byteLength",
      "9007199254740992",
    ],
    [
      "graph byteLength bigint",
      () =>
        canonicalStyleDependencyGraph([draft("theme.css", { byteLength: bigintToken as never })]),
      "invalid-byte-length",
      "byteLength",
      "999999999999999999",
    ],
    [
      "graph mimeType empty",
      () => canonicalStyleDependencyGraph([draft("theme.css", { mimeType: "" })]),
      "invalid-text",
      "mimeType",
      "",
    ],
    [
      "graph mimeType bigint",
      () => canonicalStyleDependencyGraph([draft("theme.css", { mimeType: bigintToken as never })]),
      "invalid-text",
      "mimeType",
      "999999999999999999",
    ],
    [
      "graph mimeType hostile",
      () => canonicalStyleDependencyGraph([draft("theme.css", { mimeType: hostile as never })]),
      "invalid-text",
      "mimeType",
      "toString",
    ],
  ];

  test.each(graphCases)(
    "%s refuses as coded KST_INTERNAL_FAULT",
    (_label, run, reason, field, attacker) => {
      expectStyleGraphCodedRefusal(run, reason, attacker === "" ? undefined : attacker, field);
    },
  );

  test("graph payload and id share validation and empty MIME does not alias absence", async () => {
    const omitted = [draft("theme.css")];
    const empty = [draft("theme.css", { mimeType: "" })];
    expectStyleGraphCodedRefusal(
      () => styleDependencyGraphPayload(empty),
      "invalid-text",
      undefined,
      "mimeType",
    );
    await expect(styleDependencyGraphIdOf(empty)).rejects.toEqual(
      expect.objectContaining({
        code: "KST_INTERNAL_FAULT",
        reason: "invalid-text",
        field: "mimeType",
        fault: "system",
      }),
    );
    const omittedPayload = styleDependencyGraphPayload(omitted);
    const omittedId = await styleDependencyGraphIdOf(omitted);
    expect(omittedId).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(styleDependencyGraphPayload(omitted)).toEqual(omittedPayload);
    expectStyleGraphCodedRefusal(
      () => styleDependencyGraphPayload([draft(bigintToken as never)]),
      "invalid-text",
      "999999999999999999",
      "logicalPath",
    );
    await expect(styleDependencyGraphIdOf([draft(bigintToken as never)])).rejects.toEqual(
      expect.objectContaining({
        code: "KST_INTERNAL_FAULT",
        reason: "invalid-text",
        field: "logicalPath",
      }),
    );
  });
});
