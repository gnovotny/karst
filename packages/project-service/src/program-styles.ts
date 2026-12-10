/** Release-bound program CSS. Its compiler frontier never enters project style state. */
import { workCount } from "@karst/crypto/work";
import {
  PROGRAM_DEFAULT_STYLESHEET_PATH,
  PROGRAM_STYLE_INDEX_VERSION,
  createProgramStyleCompiler,
  prebuildCatalogStyleV1,
  type ProgramStyleCompiler,
  type StoredStyleRuleIndex,
  type StylePrebuildPace,
} from "@karst/style-engine/program-style-compiler";
import { buildColdStyleCorpus } from "@karst/style-engine/cold-style-runtime";
import {
  styleEpochForCorpus,
  type ColdStyleCorpusV1,
} from "@karst/style-engine/cold-style-provider";
import { moduleStatements, type NfUnitV1, type NormNode } from "@karst/nf-core";
import { Module } from "@karst/nf-core/nodes";
import { harvestClassCandidates } from "@karst/nf-transform";
import type { StyleRuleIndex } from "@karst/style-engine/style-rule-key";
import {
  ownProgramStylesResponseV1,
  type ProgramStylesResponseV1,
} from "@karst/browser-shell/program-protocol";
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import type { ProjectSessionAuthorities } from "./session-authorities.js";
import type { ProgramActivationRelease } from "./program-activations.js";
import type { BoundProjectPublication, ProjectPublishedFile } from "./publication-store.js";
import { projectPublishedFileText } from "./publication-reader.js";

export const PROGRAM_STYLE_CORPUS_STORAGE_KEY = "internal/program-style-epoch.json";
export const PROGRAM_STYLE_CORPUS_PATH = "/__karst/internal/program-style-epoch.json";
const STYLE_INDEX_PATH = /^\/assets\/style-index\.v(\d+)\.[0-9a-f]+\.json$/u;
/** The served path of a style index file: it names the index algorithm's version. */
export function programStyleIndexPath(digestHex: string): string {
  return `/assets/style-index.v${PROGRAM_STYLE_INDEX_VERSION}.${digestHex}.json`;
}

export interface ProgramStylePublicationV1 {
  readonly index: StyleRuleIndex;
  /** The served publication's file of `index`, when `index` was read from it. */
  readonly indexFile?: ProjectPublishedFile;
  /** Private, receipt-bound archive. Only exact compiler inputs are retained. */
  readonly corpus: unknown;
}

/**
 * Pages request styles only for retained releases: the gateway's active release plus its four
 * recent promotions. Caches keep that many entries, least recently used first out; an evicted
 * epoch or binding rebuilds from its immutable publication on the next request.
 */
const RETAINED_STYLE_ENTRIES = 5;
function retained<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  create: () => Promise<T>,
): Promise<T> {
  const prior = cache.get(key);
  if (prior !== undefined) {
    cache.delete(key);
    cache.set(key, prior);
    return prior;
  }
  const pending = create();
  cache.set(key, pending);
  while (cache.size > RETAINED_STYLE_ENTRIES) cache.delete(cache.keys().next().value!);
  void pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

const epochCompilers = new Map<string, Promise<ProgramStyleCompiler>>();
function compilerFor(
  corpus: ColdStyleCorpusV1,
  authorities: ProjectSessionAuthorities,
): Promise<ProgramStyleCompiler> {
  const epochId = styleEpochForCorpus(corpus).epochId;
  return retained(epochCompilers, epochId, async () => {
    workCount("project-service.program-style-compilers");
    const cssTransformProvider =
      authorities.finalStyle.cssTransformProvider ??
      (await authorities.finalStyle.loadCssTransformProvider?.());
    return createProgramStyleCompiler({
      epochId,
      corpus,
      native: authorities.finalStyle.native,
      catalogContract: authorities.finalStyle.catalogContract,
      ...(cssTransformProvider === undefined ? {} : { cssTransformProvider }),
    });
  });
}

const archivedCorpora = new WeakMap<ColdStyleCorpusV1, unknown>();
/** One archive per corpus value, so its publication file is built once. */
function archiveCorpus(corpus: ColdStyleCorpusV1): unknown {
  if (archivedCorpora.has(corpus)) return archivedCorpora.get(corpus);
  const archived = Object.freeze(archiveCorpusValue(corpus));
  archivedCorpora.set(corpus, archived);
  return archived;
}
/** Classes and authoring evidence vary within an epoch and are not compiler inputs. */
function archiveCorpusValue(corpus: ColdStyleCorpusV1): object {
  const providerInput = {
    ...corpus.providerInput,
    modules: [],
    warmChangedModules: undefined,
    offTokenTheme: undefined,
    sourceSet: {
      documents: [],
      sourceNone: true,
      includeGlobs: [],
      excludeGlobs: [],
      inlineSafelist: [],
    },
    scannerDocumentFacts: [],
    catalogCandidates: [],
    frozenAssets: [],
  };
  return JSON.parse(
    JSON.stringify({ ...corpus, warnings: undefined, providerInput }, (_key, value) =>
      value instanceof Uint8Array ? { bytesBase64: Buffer.from(value).toString("base64") } : value,
    ),
  );
}
export function restoredProgramStyleCorpusV1(value: unknown): ColdStyleCorpusV1 {
  // This data comes only from a verified immutable publication, never a request body.
  return JSON.parse(JSON.stringify(value), (_key, member) =>
    member !== null &&
    typeof member === "object" &&
    Object.keys(member).length === 1 &&
    typeof member.bytesBase64 === "string"
      ? Uint8Array.from(Buffer.from(member.bytesBase64, "base64"))
      : member,
  ) as ColdStyleCorpusV1;
}

/** Saved material without class candidates: harvest the client projection's units (their kept bodies). */
export function programStyleCandidatesFromUnitsV1(
  units: Iterable<{
    readonly unit: Pick<NfUnitV1, "path" | "body">;
    readonly node: NormNode;
  }>,
): readonly string[] {
  return harvested(
    [...units].map(({ unit, node }) => {
      const statements = moduleStatements(node);
      return { path: unit.path, body: unit.body.map((index) => statements[index]!) };
    }),
  );
}

function harvested(
  modules: readonly { readonly path: string; readonly body: readonly NormNode[] }[],
): readonly string[] {
  return Object.freeze(
    [
      ...new Set(
        harvestClassCandidates(
          modules.map((module) => ({
            path: module.path,
            nf: Module.build([], [...module.body]),
            imports: [],
          })),
          { origin: "session", generationTier: "workspace-author" },
        ).sites.map((site) => site.candidate),
      ),
    ].sort(),
  );
}
/** The default corpus depends only on the final style authority; each authority builds it once, not per publication. */
const defaultCorpora = new WeakMap<
  ProjectSessionAuthorities["finalStyle"],
  Promise<ColdStyleCorpusV1>
>();
function defaultCorpusFor(
  finalStyle: ProjectSessionAuthorities["finalStyle"],
): Promise<ColdStyleCorpusV1> {
  let pending = defaultCorpora.get(finalStyle);
  if (pending !== undefined) return pending;
  pending = (async () => {
    // An unstyled project still supplies ordinary Tailwind utilities to programs. The
    // stand-in path is not a project file: a theme repair creates the project's stylesheet.
    const path = PROGRAM_DEFAULT_STYLESHEET_PATH;
    const built = await buildColdStyleCorpus({
      sourceFiles: [
        {
          path,
          kind: "stylesheet",
          bytes: new TextEncoder().encode('@import "tailwindcss" source(none);'),
        },
      ],
      selectedCssPaths: [path],
      modules: [],
      assets: [],
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: finalStyle.native,
      admitted: finalStyle.admitted,
      catalogContract: finalStyle.catalogContract,
    });
    if (built.kind !== "selected")
      throw new TypeError("Program default style corpus is unavailable");
    return built.corpus;
  })();
  defaultCorpora.set(finalStyle, pending);
  void pending.catch(() => {
    if (defaultCorpora.get(finalStyle) === pending) defaultCorpora.delete(finalStyle);
  });
  return pending;
}

export async function prepareProgramStylePublicationV1(input: {
  readonly corpus?: ColdStyleCorpusV1;
  readonly css: string;
  readonly authorities: ProjectSessionAuthorities;
  /** The served publication: its index is reused when its CSS is `css` and its epoch matches. */
  readonly served?: BoundProjectPublication | undefined;
}): Promise<ProgramStylePublicationV1> {
  const corpus = input.corpus ?? (await defaultCorpusFor(input.authorities.finalStyle));
  const compiler = await compilerFor(corpus, input.authorities);
  let stored: ReturnType<typeof storedIndexOf>;
  const index = compiler.index(input.css, () => (stored = storedIndexOf(input.served, input.css)));
  return Object.freeze({
    index,
    ...(stored?.index === index ? { indexFile: stored.file } : {}),
    corpus: archiveCorpus(corpus),
  });
}

/**
 * The style index `publication` stored for exactly `css`. The index is a function of the epoch
 * compiler and the CSS, so after a restart the first publication with the served CSS reads it
 * instead of rebuilding it; the compiler takes it only under its own epoch.
 */
function storedIndexOf(
  publication: BoundProjectPublication | undefined,
  css: string,
): (StoredStyleRuleIndex & { readonly file: ProjectPublishedFile }) | undefined {
  if (publication === undefined) return undefined;
  const files = publication.material.files;
  const stylesheet = files.find(
    (file) =>
      file.digest === publication.receipt.stylesheetGraph.cssDigest &&
      file.role === "browser-asset" &&
      file.encoding === "utf8",
  );
  const file = files.find(
    (candidate) =>
      candidate.servedPath.startsWith("/assets/style-index.") &&
      candidate.role === "browser-asset" &&
      candidate.encoding === "utf8",
  );
  const version = STYLE_INDEX_PATH.exec(file?.servedPath ?? "")?.[1];
  if (stylesheet?.content !== css || file === undefined || version === undefined) return undefined;
  const index = JSON.parse(file.content, (_key, value: unknown) =>
    typeof value === "object" && value !== null ? Object.freeze(value) : value,
  ) as StyleRuleIndex;
  return { version: Number(version), index, file };
}

/** The style-epoch corpus `publication` archived, or undefined when it holds none. */
function archivedCorpusOf(publication: BoundProjectPublication): ColdStyleCorpusV1 | undefined {
  const corpusFile = publication.material.files.find(
    (file) => file.storageKey === PROGRAM_STYLE_CORPUS_STORAGE_KEY && file.role === "style-corpus",
  );
  return corpusFile === undefined
    ? undefined
    : restoredProgramStyleCorpusV1(JSON.parse(projectPublishedFileText(corpusFile)));
}

/**
 * Create the compiler of `publication`'s style epoch, which the next publication in that epoch
 * (`prepareProgramStylePublicationV1`) and the page styles of `publication` share. Then, when the
 * project does not import the catalog, pre-build under `pace` the catalog style material its first
 * catalog import's preparation and delivery take (`prebuildCatalogStyleV1`). False when the
 * publication archived no corpus.
 */
export async function warmProgramStyleCompilerV1(
  publication: BoundProjectPublication,
  authorities: ProjectSessionAuthorities,
  pace?: StylePrebuildPace,
): Promise<boolean> {
  const corpus = archivedCorpusOf(publication);
  if (corpus === undefined) return false;
  await compilerFor(corpus, authorities);
  if (pace !== undefined)
    await prebuildCatalogStyleV1(corpus, authorities.finalStyle.catalogContract, pace);
  return true;
}

export interface ProgramStyleServiceV1 {
  styles(
    release: ProjectBrowserReleaseV1,
    classes: readonly string[],
    epochId?: string,
  ): Promise<ProgramStylesResponseV1>;
}
export function createProgramStyleServiceV1(input: {
  readonly authorities: () => Promise<ProjectSessionAuthorities>;
  readonly resolveRetained: (
    release: ProjectBrowserReleaseV1,
  ) => Promise<ProgramActivationRelease | null>;
}): ProgramStyleServiceV1 {
  const bindings = new Map<
    string,
    Promise<Readonly<{ index: StyleRuleIndex; compiler: ProgramStyleCompiler }>>
  >();
  function bindingFor(release: ProjectBrowserReleaseV1, basis: ProgramActivationRelease) {
    const key = `${release.publicationRef}\0${release.stylesheet.digest}\0${release.styleIndex?.digest}`;
    return retained(bindings, key, async () => {
      const publication = basis.publication;
      if (
        publication.receipt.publicationRef !== release.publicationRef ||
        publication.receipt.acceptedRevisionId !== basis.selector.acceptedRevisionId ||
        publication.receipt.projectId !== release.projectId ||
        publication.receipt.versionId !== release.versionId ||
        publication.receipt.stylesheetGraph.cssDigest !== release.stylesheet.digest ||
        release.styleIndex === undefined
      ) {
        throw new TypeError("Program styles require an exact retained release");
      }
      const indexFile = publication.material.files.find(
        (file) =>
          file.servedPath === release.styleIndex!.path &&
          file.digest === release.styleIndex!.digest,
      );
      const corpus = archivedCorpusOf(publication);
      if (indexFile === undefined || corpus === undefined)
        throw new TypeError("Program style epoch archive is absent");
      const index = JSON.parse(projectPublishedFileText(indexFile)) as StyleRuleIndex;
      const compiler = await compilerFor(corpus, await input.authorities());
      if (compiler.epochId !== index.epochId)
        throw new TypeError("Program style index differs from its retained epoch");
      return Object.freeze({ index, compiler });
    });
  }
  return Object.freeze({
    async styles(release: ProjectBrowserReleaseV1, classes: readonly string[], epochId?: string) {
      let phase: "bind" | "compile" = "bind";
      try {
        const basis = await input.resolveRetained(release);
        if (basis === null) throw new TypeError("Program styles require an exact retained release");
        const { index, compiler } = await bindingFor(release, basis);
        phase = "compile";
        if (epochId !== undefined && epochId !== index.epochId) {
          return ownProgramStylesResponseV1({
            ok: false,
            diagnostics: [
              {
                code: "KST_STYLE_EPOCH_MISMATCH",
                fault: "system",
                message: "The requested style epoch differs from the page release.",
                repair: {
                  id: "retry-after",
                  params: {
                    reason: "style-epoch-mismatch",
                    epochId,
                    currentEpochId: index.epochId,
                  },
                },
              },
            ],
          });
        }
        const result = compiler.compile(
          classes,
          index.rules.map((rule) => rule.class),
        );
        // A refused class (optimizer or CSS inspector) keeps its own code, fault, message and repair on the wire.
        return ownProgramStylesResponseV1(
          result.ok
            ? {
                ok: true,
                styles: {
                  epochId: result.epochId,
                  candidates: result.candidates,
                  classes: result.classes,
                  entries: result.entries,
                  support: result.support,
                },
              }
            : {
                ok: false,
                diagnostics: result.diagnostics.map(({ code, fault, message, repair }) => ({
                  code,
                  fault,
                  message,
                  repair,
                })),
              },
        );
      } catch (error) {
        return ownProgramStylesResponseV1({
          ok: false,
          diagnostics: [
            {
              code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
              fault: "system",
              message:
                error instanceof Error
                  ? error.message
                  : "The retained program style epoch is unavailable.",
              repair: {
                id: "report-system-fault",
                params: { component: "program-style-epoch", phase },
              },
            },
          ],
        });
      }
    },
  });
}
