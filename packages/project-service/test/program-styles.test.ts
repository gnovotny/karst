import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { createProgramStyleCompiler, styleEpochForCorpus } from "@karst/style-engine";
import {
  CATALOG_THEME_ADMITTED_MANIFEST,
  STARTER_APP_CSS,
} from "../../style-engine/test/catalog-theme-fixture.js";
import {
  buildColdStyleCorpus,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "@karst/style-engine/cold-style-runtime";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { normalizeStyleRules } from "../../style-engine/src/style-rule-normalization.js";
import type { ProjectSessionAuthorities } from "../src/session-authorities.js";
import { canonicalPublicationJson } from "../src/publication-receipt.js";
import { PROGRAM_STYLE_INDEX_VERSION } from "@karst/style-engine/program-style-compiler";
import type { BoundProjectPublication, ProjectPublishedFile } from "../src/publication-store.js";
import type { ProgramActivationRelease } from "../src/program-activations.js";
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import {
  createProgramStyleServiceV1,
  prepareProgramStylePublicationV1,
  restoredProgramStyleCorpusV1,
  programStyleIndexPath,
  PROGRAM_STYLE_CORPUS_STORAGE_KEY,
  PROGRAM_STYLE_CORPUS_PATH,
} from "../src/program-styles.js";

const encoder = new TextEncoder();
const native = styleCompileNativeAuthority();
const authorities = {
  finalStyle: {
    native,
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
  },
} as ProjectSessionAuthorities;
function file(
  storageKey: string,
  servedPath: string,
  role: ProjectPublishedFile["role"],
  value: unknown,
): ProjectPublishedFile {
  const content = JSON.stringify(value);
  return {
    storageKey,
    servedPath,
    role,
    content,
    encoding: "utf8",
    digest: hashCanonicalId("b3:", encoder.encode(content)) as `b3:${string}`,
  };
}
async function fixture(
  projectCss = '@import "tailwindcss" source(none); @utility custom-card { padding: 17px; }',
) {
  const built = await buildColdStyleCorpus({
    sourceFiles: [{ path: "style.css", kind: "stylesheet", bytes: encoder.encode(projectCss) }],
    selectedCssPaths: ["style.css"],
    modules: [],
    assets: [],
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native,
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
  });
  if (built.kind !== "selected") throw new Error(JSON.stringify(built));
  const corpus = built.corpus;
  const compiler = await createProgramStyleCompiler({
    epochId: styleEpochForCorpus(corpus).epochId,
    corpus,
    native,
    catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
  });
  const generated = compiler.compile(["flex"]);
  if (!generated.ok) throw new Error(JSON.stringify(generated));
  const css = normalizeStyleRules(
    `@layer utilities{${generated.entries.map((entry) => entry.css).join("")}}`,
    new Map(generated.entries.map((entry) => [entry.class, entry.key])),
  ).css;
  const prepared = await prepareProgramStylePublicationV1({ corpus, css, authorities });
  const corpusFile = file(
    PROGRAM_STYLE_CORPUS_STORAGE_KEY,
    PROGRAM_STYLE_CORPUS_PATH,
    "style-corpus",
    prepared.corpus,
  );
  const publications = new Map<string, BoundProjectPublication>();
  function release(id: string, covered: boolean): ProjectBrowserReleaseV1 {
    const indexFile = file(
      `assets/style-index.${id}.json`,
      `/assets/style-index.${id}.json`,
      "browser-asset",
      covered ? prepared.index : { epochId: prepared.index.epochId, rules: [] },
    );
    const result = {
      projectId: `npr2_b3:${"d".repeat(32)}`,
      versionId: `b3:${id.repeat(32)}`,
      publicationRef: `publication-${id}`,
      stylesheet: {
        path: `/assets/style.${id}.css`,
        digest: `b3:${id.repeat(32)}`,
        bytes: 12,
        mediaType: "text/css",
      },
      revision: {
        path: "/assets/client-revision.json",
        digest: `b3:${"c".repeat(32)}`,
        bytes: 1,
        mediaType: "application/json",
      },
      styleIndex: {
        path: indexFile.servedPath,
        digest: indexFile.digest,
        bytes: encoder.encode(indexFile.content).byteLength,
      },
    } as unknown as ProjectBrowserReleaseV1;
    publications.set(result.publicationRef, {
      receipt: {
        publicationRef: result.publicationRef,
        projectId: result.projectId,
        versionId: result.versionId,
        acceptedRevisionId: `apr2_b3:${"e".repeat(32)}`,
        stylesheetGraph: { cssDigest: result.stylesheet.digest },
      },
      material: { files: [indexFile, corpusFile] },
    } as unknown as BoundProjectPublication);
    return result;
  }
  const a = release("a", true),
    b = release("b", false);
  const service = createProgramStyleServiceV1({
    authorities: async () => authorities,
    resolveRetained: async (release) =>
      ({
        selector: {
          acceptedRevisionId: `apr2_b3:${"e".repeat(32)}`,
          acceptedRecordId: `aprr3_b3:${"f".repeat(32)}`,
        },
        publication: publications.get(release.publicationRef),
      }) as unknown as ProgramActivationRelease,
  });
  return { service, a, b, corpus, prepared, publications, css };
}

describe("release-bound program style delivery", () => {
  it("returns every needed rule on retry and uses only the named page's coverage", async () => {
    const { service, a, b } = await fixture();
    const first = await service.styles(a, ["w-13", "flex", "group", "bogus"]);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(JSON.stringify(first));
    expect(first.styles.classes).toEqual(["flex", "group", "w-13"]);
    expect(first.styles.entries.map((entry) => entry.class)).toEqual(["w-13"]);
    expect(await service.styles(a, ["w-13", "flex", "group", "bogus"])).toEqual(first);
    const other = await service.styles(b, ["flex"]);
    expect(other.ok && other.styles.entries.map((entry) => entry.class)).toEqual(["flex"]);
    expect(await service.styles(a, ["flex"])).toMatchObject({ ok: true, styles: { entries: [] } });
    const responsive = await service.styles(a, ["md:w-auto", "group-hover:flex"]);
    expect(responsive.ok).toBe(true);
    if (!responsive.ok) throw new Error(JSON.stringify(responsive));
    expect(responsive.styles.entries.map((entry) => entry.class)).toEqual([
      "group-hover:flex",
      "md:w-auto",
    ]);
    expect(
      responsive.styles.entries
        .flatMap((entry) => entry.key[0])
        .every((label) => label.root !== undefined),
    ).toBe(true);
    const descendant = await service.styles(a, ["[&_.flex]:bg-red-500"]);
    expect(descendant.ok).toBe(true);
    if (!descendant.ok) throw new Error(JSON.stringify(descendant));
    expect(descendant.styles.entries.map((entry) => entry.class)).toEqual(["[&_.flex]:bg-red-500"]);
    expect(descendant.styles.entries[0]!.css).toContain(" .flex");
  });

  it("a publication with the previous one's CSS reuses its index; changed CSS rebuilds it", async () => {
    const { service, a, corpus, prepared, css } = await fixture();
    const fresh = await createProgramStyleCompiler({
      epochId: prepared.index.epochId,
      corpus,
      native,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    // Program style requests compile classes on the same epoch compiler between publications.
    expect(await service.styles(a, ["shadow-md", "animate-spin", "md:w-auto"])).toMatchObject({
      ok: true,
    });
    const again = await prepareProgramStylePublicationV1({ corpus, css, authorities });
    expect(again.index).toBe(prepared.index);
    expect(again.index).toEqual(fresh.index(css));

    const generated = fresh.compile(["flex", "w-13"]);
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    const changedCss = normalizeStyleRules(
      `@layer utilities{${generated.entries.map((entry) => entry.css).join("")}}`,
      new Map(generated.entries.map((entry) => [entry.class, entry.key])),
    ).css;
    const changed = await prepareProgramStylePublicationV1({
      corpus,
      css: changedCss,
      authorities,
    });
    expect(changed.index).not.toBe(prepared.index);
    expect(changed.index.rules.map((rule) => rule.class)).toEqual(["flex", "w-13"]);
    expect(changed.index).toEqual(fresh.index(changedCss));
    // One previous index is retained: returning to the first CSS rebuilds an equal index.
    const back = await prepareProgramStylePublicationV1({ corpus, css, authorities });
    expect(back.index).not.toBe(prepared.index);
    expect(back.index).toEqual(prepared.index);
  });

  it("rebuilds an exact epoch from its private retained archive and preserves custom utilities", async () => {
    const { corpus, prepared, css } = await fixture();
    const restored = restoredProgramStyleCorpusV1(JSON.parse(JSON.stringify(prepared.corpus)));
    expect(styleEpochForCorpus(restored).epochId).toBe(styleEpochForCorpus(corpus).epochId);
    const restarted = await createProgramStyleCompiler({
      epochId: prepared.index.epochId,
      corpus: restored,
      native,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    expect(restarted.index(css)).toEqual(prepared.index);
    expect(restarted.compile(["custom-card"])).toMatchObject({
      ok: true,
      entries: [{ class: "custom-card" }],
    });
  });

  it("a restarted process creates a served publication's epoch compiler once at warm, and the next publication in that epoch reuses it", async () => {
    const { corpus, css, publications } = await fixture();
    // A fresh module instance stands for the restarted process: no epoch compiler exists yet.
    vi.resetModules();
    const counts = new Map<string, number>();
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const restarted = await import("../src/program-styles.js");
      const created = () => counts.get("project-service.program-style-compilers") ?? 0;
      const designSystems = () => counts.get("style-engine.design-systems") ?? 0;
      const served = publications.get("publication-a")!;
      expect(await restarted.warmProgramStyleCompilerV1(served, authorities)).toBe(true);
      expect([created(), designSystems()]).toEqual([1, 1]);
      // With a pace it also pre-builds the catalog style material of this epoch's stylesheets.
      expect(await restarted.warmProgramStyleCompilerV1(served, authorities, async () => {})).toBe(
        true,
      );
      expect([created(), designSystems()]).toEqual([1, 2]);
      await restarted.prepareProgramStylePublicationV1({ corpus, css, authorities });
      expect(created()).toBe(1);
      const archiveless = {
        ...served,
        material: { files: served.material.files.filter((entry) => entry.role !== "style-corpus") },
      } as unknown as BoundProjectPublication;
      expect(await restarted.warmProgramStyleCompilerV1(archiveless, authorities)).toBe(false);
      expect(created()).toBe(1);
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  });

  it("after a restart the first publication with the served CSS takes the served index file, which a rebuild reproduces", async () => {
    const { corpus, css, prepared } = await fixture();
    const fresh = await createProgramStyleCompiler({
      epochId: prepared.index.epochId,
      corpus,
      native,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    // The served release as a publication stores it: its stylesheet and its canonical index file.
    const served = (stylesheetCss: string, index: unknown, staleVersion = false) => {
      const stylesheet = {
        ...file("assets/style.s.css", "/s.css", "browser-asset", ""),
        content: stylesheetCss,
      };
      const content = canonicalPublicationJson(index);
      const digest = hashCanonicalId("b3:", encoder.encode(content)) as `b3:${string}`;
      const path = staleVersion
        ? `/assets/style-index.v${PROGRAM_STYLE_INDEX_VERSION - 1}.${digest.slice(3)}.json`
        : programStyleIndexPath(digest.slice(3));
      const indexFile = { ...file(path.slice(1), path, "browser-asset", ""), content, digest };
      return {
        indexFile,
        publication: {
          receipt: { stylesheetGraph: { cssDigest: stylesheet.digest } },
          material: { files: [stylesheet, indexFile] },
        } as unknown as BoundProjectPublication,
      };
    };
    // A fresh module instance stands for the restarted process: its epoch compiler has no index.
    vi.resetModules();
    const restarted = await import("../src/program-styles.js");
    const same = served(css, prepared.index);
    const taken = await restarted.prepareProgramStylePublicationV1({
      corpus,
      css,
      authorities,
      served: same.publication,
    });
    expect(taken.indexFile).toBe(same.indexFile);
    // Warm = cold: the rebuilt index and its file bytes are the stored ones.
    expect(taken.index).toEqual(fresh.index(css));
    expect(canonicalPublicationJson(fresh.index(css))).toBe(same.indexFile.content);
    // The compiler keeps it: the next publication with this CSS reads nothing.
    const next = await restarted.prepareProgramStylePublicationV1({ corpus, css, authorities });
    expect(next.index).toBe(taken.index);

    // Another CSS text, another epoch's index or another index version is rebuilt.
    for (const mismatch of [
      served(`${css} `, prepared.index),
      served(css, { ...prepared.index, epochId: "other-epoch" }),
      served(css, prepared.index, true),
    ]) {
      vi.resetModules();
      const other = await import("../src/program-styles.js");
      const rebuilt = await other.prepareProgramStylePublicationV1({
        corpus,
        css,
        authorities,
        served: mismatch.publication,
      });
      expect(rebuilt.indexFile).toBeUndefined();
      expect(rebuilt.index).toEqual(fresh.index(css));
    }
  });

  it("refuses mismatched epochs with a retry repair and refuses releases without compiler material", async () => {
    const { service, a } = await fixture();
    expect(await service.styles(a, ["flex"], "stale-epoch")).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLE_EPOCH_MISMATCH",
          repair: { id: "retry-after", params: { reason: "style-epoch-mismatch" } },
        },
      ],
    });
    const { styleIndex: _index, ...legacy } = a;
    expect(await service.styles(legacy, ["flex"])).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
          repair: {
            id: "report-system-fault",
            params: { component: "program-style-epoch", phase: "bind" },
          },
        },
      ],
    });
  });

  it("compiles a program's catalog-theme classes against a starter-derived project's theme", async () => {
    const built = await buildColdStyleCorpus({
      sourceFiles: [
        { path: "src/App.css", kind: "stylesheet", bytes: encoder.encode(STARTER_APP_CSS) },
      ],
      selectedCssPaths: ["src/App.css"],
      modules: [],
      assets: [],
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: CATALOG_THEME_ADMITTED_MANIFEST,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const compiler = await createProgramStyleCompiler({
      epochId: styleEpochForCorpus(built.corpus).epochId,
      corpus: built.corpus,
      native,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    const classes = ["bg-primary", "hover:bg-primary/90", "text-primary-foreground"];
    const result = compiler.compile(classes);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.classes).toEqual(classes);
    expect(result.entries.find((entry) => entry.class === "bg-primary")?.css).toContain(
      "var(--color-primary)",
    );
    // The theme mapping travels as a theme-layer support entry with the project's value.
    expect(result.support.map((entry) => entry.css).join("")).toContain(
      "--color-primary:var(--primary)",
    );
  });

  it("refuses catalog classes an unthemed project cannot style with KST_CATALOG_THEME_MISSING and the theme-import repair", async () => {
    const { service, a } = await fixture();
    expect(await service.styles(a, ["flex", "bg-primary", "w-13"])).toEqual({
      ok: false,
      diagnostics: [
        {
          code: "KST_CATALOG_THEME_MISSING",
          fault: "user",
          message: expect.any(String),
          repair: {
            id: "import-catalog-theme",
            params: expect.objectContaining({
              stylesheet: "style.css",
              create: false,
              insert: '@import "karst/catalog/theme.css";',
              classes: ["bg-primary"],
            }),
          },
        },
      ],
    });
    // Plain Tailwind classes need no theme.
    expect(await service.styles(a, ["flex", "w-13"])).toMatchObject({ ok: true });
  });

  it("the default epoch of a project without CSS repairs a catalog class by creating the stylesheet", async () => {
    const prepared = await prepareProgramStylePublicationV1({ css: "", authorities });
    // A later publication reuses the authority's default corpus and archives the same epoch.
    const again = await prepareProgramStylePublicationV1({ css: "", authorities });
    expect(again.index).toEqual(prepared.index);
    expect(again.corpus).toEqual(prepared.corpus);
    const restored = restoredProgramStyleCorpusV1(JSON.parse(JSON.stringify(prepared.corpus)));
    const compiler = await createProgramStyleCompiler({
      epochId: prepared.index.epochId,
      corpus: restored,
      native,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    });
    expect(compiler.compile(["flex", "w-13"])).toMatchObject({ ok: true });
    expect(compiler.compile(["bg-primary"])).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_CATALOG_THEME_MISSING",
          repair: {
            id: "import-catalog-theme",
            params: { stylesheet: "src/app.css", create: true, classes: ["bg-primary"] },
          },
        },
      ],
    });
  });

  it("refuses a @utility holding only an @property rule as a user fault naming the utility", async () => {
    const { service, a } = await fixture(
      '@import "tailwindcss" source(none); @utility only-property { @property --only { syntax: "*"; inherits: false; } }',
    );
    const response = await service.styles(a, ["flex", "only-property"]);
    expect(response).toEqual({
      ok: false,
      diagnostics: [
        {
          code: "KST_STYLESHEET_SYNTAX_INVALID",
          fault: "user",
          message: expect.stringContaining("@utility only-property"),
          repair: {
            id: "fix-stylesheet-syntax",
            params: { reason: "utility-without-rule", utility: "only-property", path: "style.css" },
          },
        },
      ],
    });
  });
});
