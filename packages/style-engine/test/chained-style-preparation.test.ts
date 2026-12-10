/**
 * Chained style preparation (chained call preparation step 6): a step that continues the previous
 * step's discovery evidence and compiler prepares exactly what a cold preparation of the same
 * project prepares: candidates, CSS, warnings and every style identity.
 */
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";

import {
  createColdStyleProvider,
  styleEpochForCorpus,
  type AcceptedColdStyleMaterialV1,
  type BoundColdStyleSettlementV2,
  type ColdStyleCompileRequest,
  type ColdStyleCorpusV1,
  type WarmStyleDiscoveryRequest,
} from "../src/cold-style-provider";
import {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { styleCompileNativeAuthority } from "./native-fixture";

type Mode = "nf" | "tailwind-scanner";

/**
 * A project: module sources, the modules that import `karst/catalog`, its one stylesheet and its
 * catalog CSS mode (`prebuilt` when absent).
 */
interface Project {
  readonly modules: Readonly<Record<string, string>>;
  readonly catalog: readonly string[];
  readonly css: string;
  readonly catalogCss?: "prebuilt" | "compiled";
}

const E = new TextEncoder();
const SIGNAL = new AbortController().signal;
const TAILWIND = '@import "tailwindcss";\n';

function id<P extends "npr2_b3:" | "prep3_b3:" | "apr2_b3:" | "aprr3_b3:">(
  prefix: P,
  value: string,
): `${P}${string}` {
  return hashCanonicalId(prefix, E.encode(value)) as `${P}${string}`;
}

async function corpusFor(project: Project, mode: Mode): Promise<ColdStyleCorpusV1> {
  const sources = Object.entries(project.modules).map(([path, source]) => ({ path, source }));
  const catalog = new Set(project.catalog);
  const modules = (
    await normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1 })
  ).files.map((file) =>
    catalog.has(file.path)
      ? Object.freeze({
          ...file,
          imports: Object.freeze([
            ...file.imports,
            Object.freeze({ local: "Button", imported: "Button", specifier: "karst/catalog" }),
          ]),
        })
      : file,
  );
  const built = await buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      ...sources.map((file) => ({
        path: file.path,
        kind: "module" as const,
        bytes: E.encode(file.source),
      })),
      { path: "styles/app.css", kind: "stylesheet" as const, bytes: E.encode(project.css) },
    ],
    selectedCssPaths: ["styles/app.css"],
    modules,
    assets: [],
    candidateDiscovery: mode,
    ...(project.catalogCss === undefined ? {} : { catalogCss: project.catalogCss }),
    provenance: { origin: "session", generationTier: "workspace-author" },
    native: styleCompileNativeAuthority(),
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
  if (built.kind !== "selected") throw new Error(`corpus ${built.kind}`);
  return built.corpus;
}

/**
 * Injected faults: a complete discovery that refuses, and a compile of a taken compiler that
 * stops before it starts (as an abort at its first await does).
 */
interface Faults {
  readonly refuseComplete?: true;
  readonly stopTake?: true;
}

const INJECTED = Object.freeze({
  code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
  fault: "system",
  message: "injected refusal",
  repair: { id: "report-system-fault", params: { component: "test" } },
});

/** A provider over a real pinned runtime, recording complete discoveries and compile purposes. */
function styleProvider(faults: Faults = {}) {
  const runtime = createPinnedColdStyleRuntime({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    native: styleCompileNativeAuthority(),
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
  const calls = { complete: 0, stopped: 0, purposes: [] as ColdStyleCompileRequest["purpose"][] };
  const provider = createColdStyleProvider({
    ...runtime,
    async discoverWarm(request: WarmStyleDiscoveryRequest, signal: AbortSignal) {
      const attempt = await runtime.discoverWarm(request, signal);
      if (request.complete === true && faults.refuseComplete === true)
        return { ok: false, diagnostics: [INJECTED], work: attempt.work } as never;
      if (request.complete === true && attempt.ok) calls.complete += 1;
      return attempt;
    },
    async compile(request: ColdStyleCompileRequest, signal: AbortSignal) {
      calls.purposes.push(request.purpose);
      if (
        faults.stopTake === true &&
        request.purpose === "prospective-extension" &&
        request.basisFrontier !== undefined
      ) {
        calls.stopped += 1;
        return runtime.compile(request, AbortSignal.abort());
      }
      return runtime.compile(request, signal);
    },
    async loadAccepted() {
      throw new Error("no recovery here");
    },
  });
  return { runtime, provider, calls };
}

function changedPaths(before: Project, after: Project): readonly string[] {
  const paths = new Set([...Object.keys(before.modules), ...Object.keys(after.modules)]);
  return [...paths]
    .filter(
      (path) =>
        before.modules[path] !== after.modules[path] ||
        before.catalog.includes(path) !== after.catalog.includes(path),
    )
    .sort();
}

const css = (material: { readonly artifact: { readonly css: { readonly bytes: Uint8Array } } }) =>
  new TextDecoder().decode(material.artifact.css.bytes);

const ANY_CATALOG = hashCanonicalId("b3:", E.encode("any catalog")) as `b3:${string}`;

/** The corpus's epoch but for its catalog authority, which discovery does not read. */
const discoveryEpochId = (corpus: ColdStyleCorpusV1) =>
  styleEpochForCorpus({
    ...corpus,
    authority: { ...corpus.authority, catalogAuthorityId: ANY_CATALOG },
  }).epochId;

/**
 * Prepares `steps` from the accepted revision as one chain, each step continuing from the
 * previous, and compares every step with a cold preparation of the same project by another
 * provider. `history` is opened, then each later project is committed as a warm successor; the
 * last is the accepted revision. Returns how many steps continued discovery (from the previous
 * step or the accepted revision) and how many took the previous step's compiler.
 */
async function runChain(
  mode: Mode,
  history: readonly Project[],
  steps: readonly Project[],
  label: string,
  faults: Faults = {},
) {
  const chain = styleProvider(faults);
  const cold = styleProvider();
  let material: AcceptedColdStyleMaterialV1 | undefined;
  for (const [index, project] of history.entries()) {
    const corpus = await corpusFor(project, mode);
    const normalizedProjectRevisionId = id("npr2_b3:", `${label}:H${index}`);
    const prepared =
      material === undefined
        ? await chain.provider.prepare(
            { kind: "opening", normalizedProjectRevisionId, corpus },
            SIGNAL,
          )
        : await chain.provider.prepareWarm(
            {
              normalizedProjectRevisionId,
              corpus,
              accepted: material,
              changedSourcePaths: changedPaths(history[index - 1]!, project),
              changedAssetPaths: [],
            },
            SIGNAL,
          );
    if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
    const acceptedRevisionId = id("apr2_b3:", `${label}:H${index}`);
    const bound = await chain.provider.bindSettlement(
      prepared.value.settlement,
      id("prep3_b3:", `${label}:H${index}`),
    );
    if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
    await chain.provider.settle(bound.value, {
      kind: "committed",
      preparedRevisionId: bound.value.preparedRevisionId,
      acceptedRevisionId,
    });
    material = Object.freeze({
      acceptedRevisionId,
      acceptedRecordId: id("aprr3_b3:", `${label}:H${index}`),
      ...prepared.value.material,
    });
  }
  const accepted = history.at(-1)!;
  const acceptedMaterial = material!;
  const acceptedDiscoveryEpochId = discoveryEpochId(await corpusFor(accepted, mode));
  const used = { discovery: 0, compiler: 0 };
  let refused = 0;
  let tip:
    | {
        readonly bound: BoundColdStyleSettlementV2;
        readonly normalized: `npr2_b3:${string}`;
        readonly project: Project;
        readonly epochId: string;
        readonly discoveryEpochId: string;
        readonly reset: boolean;
        readonly candidates: readonly string[];
      }
    | undefined;
  for (const [index, project] of steps.entries()) {
    const corpus = await corpusFor(project, mode);
    const normalized = id("npr2_b3:", `${label}:${index}`);
    const sinceTip = tip === undefined ? [] : changedPaths(tip.project, project);
    const before = {
      complete: chain.calls.complete,
      stopped: chain.calls.stopped,
      compiles: chain.calls.purposes.length,
    };
    const chained = await chain.provider.prepareWarm(
      {
        normalizedProjectRevisionId: normalized,
        corpus,
        accepted: acceptedMaterial,
        changedSourcePaths: changedPaths(accepted, project),
        changedAssetPaths: [],
        ...(tip === undefined
          ? {}
          : {
              chain: {
                basis: tip.bound,
                basisNormalizedProjectRevisionId: tip.normalized,
                changedSourcePaths: sinceTip,
              },
            }),
      },
      SIGNAL,
    );
    const reference = await cold.provider.prepare(
      {
        kind: "ordinary-successor",
        normalizedProjectRevisionId: normalized,
        corpus,
        accepted: acceptedMaterial,
      },
      SIGNAL,
    );
    const where = `${label} step ${index}`;
    if (chained.kind !== "prepared" && chain.calls.stopped > before.stopped) {
      // The stopped compile refuses this step; the next starts from the accepted revision.
      if (reference.kind === "prepared")
        await cold.provider.discardSettlement(reference.value.settlement);
      if (tip !== undefined)
        await chain.provider.settle(tip.bound, {
          kind: "not-committed",
          preparedRevisionId: tip.bound.preparedRevisionId,
        });
      tip = undefined;
      continue;
    }
    if (chained.kind !== "prepared" || reference.kind !== "prepared") {
      // A refusal refuses both ways, and the next step starts from the accepted revision.
      expect(chained.kind, where).toBe(reference.kind);
      expect("diagnostics" in chained && chained.diagnostics, where).toEqual(
        "diagnostics" in reference && reference.diagnostics,
      );
      if (tip !== undefined)
        await chain.provider.settle(tip.bound, {
          kind: "not-committed",
          preparedRevisionId: tip.bound.preparedRevisionId,
        });
      refused += 1;
      tip = undefined;
      continue;
    }
    expect(chained.value.binding, where).toEqual(reference.value.binding);
    expect(css(chained.value.material), where).toBe(css(reference.value.material));
    expect(chained.value.material.warnings, where).toEqual(reference.value.material.warnings);
    const binding = reference.value.binding;
    const reset = binding.accumulatorReset !== "none";
    // A reset step continues the discovery of the previous step, else of the accepted revision,
    // under its epoch but for catalog activation; it takes a compiler only under the same epoch.
    const fromTip = tip !== undefined && tip.discoveryEpochId === discoveryEpochId(corpus) && reset;
    const continues = fromTip || (reset && acceptedDiscoveryEpochId === discoveryEpochId(corpus));
    const continued = chain.calls.complete - before.complete;
    expect(continued, `${where} continued discovery`).toBe(
      continues && faults.refuseComplete !== true ? 1 : 0,
    );
    const kept = new Set(binding.candidateAdditions);
    const takes =
      fromTip &&
      tip!.epochId === binding.epochId &&
      tip!.reset &&
      tip!.candidates.every((candidate) => kept.has(candidate));
    const purposes = chain.calls.purposes.slice(before.compiles);
    expect(purposes.includes("prospective-extension") && reset, `${where} took compiler`).toBe(
      takes,
    );
    used.discovery += continued;
    used.compiler += takes ? 1 : 0;
    const bound = await chain.provider.bindSettlement(
      chained.value.settlement,
      id("prep3_b3:", `${label}:${index}`),
    );
    if (bound.kind !== "bound") throw new Error(JSON.stringify(bound));
    // The join releases the previous step once its successor is prepared.
    if (tip !== undefined) {
      const released = await chain.provider.settle(tip.bound, {
        kind: "not-committed",
        preparedRevisionId: tip.bound.preparedRevisionId,
      });
      expect(released.kind).toBe("settled");
    }
    await cold.provider.discardSettlement(reference.value.settlement);
    tip = {
      bound: bound.value,
      normalized,
      project,
      epochId: binding.epochId,
      discoveryEpochId: discoveryEpochId(corpus),
      reset,
      candidates: binding.candidateAdditions,
    };
  }
  // The last step commits; the compiler it took is the accepted revision's, and a warm successor
  // extends it like any other.
  if (tip !== undefined) {
    const settled = await chain.provider.settle(tip.bound, {
      kind: "committed",
      preparedRevisionId: tip.bound.preparedRevisionId,
      acceptedRevisionId: id("apr2_b3:", `${label}:last`),
    });
    expect(settled.kind).toBe("settled");
  }
  // Every prospective compiler was promoted or released; only the accepted ones remain.
  expect(chain.runtime.prospectiveFrontierCount()).toBe(0);
  return { ...used, stopped: chain.calls.stopped, refused };
}

/** A project whose modules render `classes` in a JSX class and also mention a CSS variable. */
function moduleSource(name: string, classes: readonly string[], extra = ""): string {
  return `export const ${name} = () => <div class="${classes.join(" ")}">${name}</div>;\n${extra}`;
}

/** The stylesheet excludes one module by path: a glob that must match a current module. */
const EXCLUDE_ABOUT = `${TAILWIND}@source not "../src/pages/about.tsx";\n`;

/** Another stylesheet, so another epoch, in both discovery modes. */
const RESTYLED = `${TAILWIND}.brand { color: red; }\n`;

const STARTER: Project = {
  modules: {
    "src/app.tsx": moduleSource("App", ["min-h-screen", "p-4"]),
    "src/pages/home.tsx": moduleSource("Home", ["text-lg", "font-bold"]),
    "src/pages/about.tsx": moduleSource("About", ["text-sm", "underline"]),
  },
  catalog: [],
  css: TAILWIND,
};

function withModules(
  project: Project,
  changes: Readonly<Record<string, string | null>>,
  catalog: readonly string[] = project.catalog,
): Project {
  const modules: Record<string, string> = { ...project.modules };
  for (const [path, source] of Object.entries(changes)) {
    if (source === null) delete modules[path];
    else modules[path] = source;
  }
  return { ...project, modules, catalog: catalog.filter((path) => path in modules) };
}

/** The first CRUD call's shape: a catalog page appears, then grows, shrinks and loses a module. */
function crudChain(): readonly Project[] {
  const page = withModules(
    STARTER,
    {
      "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "gap-3", "flex"]),
      "src/app.tsx": moduleSource("App", ["min-h-screen", "p-4", "grid"]),
    },
    ["src/pages/todos.tsx"],
  );
  const grown = withModules(page, {
    "src/lib/todos.ts": 'export const brand = "var(--brand-x)";\n',
    "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "gap-3", "flex", "rounded-lg"]),
  });
  const linked = withModules(grown, {
    "src/pages/todo.tsx": moduleSource("Todo", ["bg-primary", "text-primary-foreground"]),
  });
  const shrunk = withModules(linked, {
    "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "flex"]),
  });
  const deleted = withModules(shrunk, { "src/pages/about.tsx": null, "src/lib/todos.ts": null });
  return [page, grown, linked, shrunk, deleted];
}

/**
 * An import whose target moves from `widget.tsx` to `widget.ts`: the importer's bytes and print
 * stay, its resolved target changes.
 */
function movedTargetChain(): readonly Project[] {
  const home = `import { Widget } from "../widget";\n${moduleSource("Home", ["text-lg"])}`;
  const base = withModules(
    STARTER,
    {
      "src/widget.tsx": `export const Widget = () => <b class="border p-2">w</b>;\n`,
      "src/pages/home.tsx": home,
    },
    ["src/pages/home.tsx"],
  );
  const moved = withModules(base, {
    "src/widget.tsx": null,
    "src/widget.ts": "export const Widget = () => null;\n",
  });
  const edited = withModules(moved, {
    "src/pages/about.tsx": moduleSource("About", ["text-sm", "underline", "italic"]),
  });
  return [base, moved, edited];
}

const SEEDS = [1, 2, 3, 4, 5];

const CLASSES = [
  "p-4",
  "m-2",
  "flex",
  "grid",
  "gap-3",
  "rounded",
  "shadow",
  "underline",
  "text-red-500",
  "bg-blue-200",
  "hover:bg-green-300",
  "md:flex",
  "w-1/2",
  "bg-primary",
  "text-primary-foreground",
] as const;

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A generated chain from `STARTER`: each step adds, edits or deletes a module, imports or drops
 * the catalog in one, or switches the stylesheet (a new epoch). The first step imports the
 * catalog. In scanner mode the stylesheets include `@source` path globs, which refuse (KST_STYLE_SOURCE_OUTSIDE_GRAPH)
 * once their module is deleted.
 */
function generatedChain(seed: number, length: number, mode: Mode): readonly Project[] {
  const stylesheets = [
    TAILWIND,
    `${TAILWIND}@source inline("italic shadow");\n`,
    ...(mode === "nf"
      ? []
      : [
          EXCLUDE_ABOUT,
          `${TAILWIND}@source "../src/m1.tsx";\n@source not "../src/pages/home.tsx";\n`,
        ]),
  ];
  const random = prng(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const classes = () =>
    [...new Set(Array.from({ length: 1 + Math.floor(random() * 4) }, () => pick(CLASSES)))].sort();
  let next = 0;
  const source = () => {
    next += 1;
    const extra = random() < 0.3 ? `export const tone${next} = "var(--tone-${next})";\n` : "";
    return moduleSource(`M${next}`, classes(), extra);
  };
  let project = withModules(STARTER, { "src/pages/catalog.tsx": source() }, [
    "src/pages/catalog.tsx",
  ]);
  const steps: Project[] = [project];
  while (steps.length < length) {
    const paths = Object.keys(project.modules).sort();
    const roll = random();
    if (roll < 0.3) {
      project = withModules(project, { [`src/m${next + 1}.tsx`]: source() });
    } else if (roll < 0.6) {
      project = withModules(project, { [pick(paths)]: source() });
    } else if (roll < 0.75 && paths.length > 2) {
      project = withModules(project, { [pick(paths)]: null });
    } else if (roll < 0.9) {
      const path = pick(paths);
      project = withModules(
        project,
        {},
        project.catalog.includes(path)
          ? project.catalog.filter((other) => other !== path)
          : [...project.catalog, path],
      );
    } else {
      project = { ...project, css: pick(stylesheets.filter((css) => css !== project.css)) };
    }
    steps.push(project);
  }
  return steps;
}

describe("warm style preparation equals cold preparation", () => {
  test("an `@source` path glob survives an unrelated edit and a delete-only step", async () => {
    // No step changes the epoch: each is an ordinary warm successor of the accepted revision.
    const accepted: Project = { ...STARTER, css: EXCLUDE_ABOUT };
    const edited = withModules(accepted, { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) });
    const deleted = withModules(edited, { "src/pages/home.tsx": null });
    const used = await runChain("tailwind-scanner", [accepted], [edited, deleted], "warm-glob");
    expect(used).toEqual({ discovery: 0, compiler: 0, stopped: 0, refused: 0 });
  });
});

describe("chained style preparation equals cold preparation", () => {
  test("tailwind-scanner: a chain under an `@source` path glob continues discovery", async () => {
    const accepted: Project = { ...STARTER, css: EXCLUDE_ABOUT };
    const page = withModules(
      accepted,
      { "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "flex"]) },
      ["src/pages/todos.tsx"],
    );
    const edited = withModules(page, { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) });
    const deleted = withModules(edited, { "src/pages/home.tsx": null });
    const used = await runChain(
      "tailwind-scanner",
      [accepted],
      [page, edited, deleted],
      "chain-glob",
    );
    expect(used.discovery).toBe(3);
  });

  for (const mode of ["tailwind-scanner", "nf"] as const) {
    test(`${mode}: a first CRUD call's chain continues discovery and the compiler`, async () => {
      // The accepted revision is a warm successor, whose evidence keeps module tokens.
      const warm = withModules(STARTER, {
        "src/pages/about.tsx": moduleSource("About", ["text-sm", "underline", "italic"]),
      });
      const used = await runChain(mode, [STARTER, warm], crudChain(), `crud-${mode}`);
      // The page step's first catalog import resets and continues the accepted revision's
      // discovery; the next four continue the step before. The two that only add candidates take
      // the previous step's compiler; the shrink and the deletion drop some and build a new one.
      expect(used).toEqual({ discovery: 5, compiler: 2, stopped: 0, refused: 0 });
    });

    test(`${mode}: a first catalog import continues the previous step's discovery, not its compiler`, async () => {
      // Step 0 is a warm successor of the accepted revision; its evidence keeps module tokens.
      const edited = withModules(STARTER, { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) });
      const imported = withModules(
        edited,
        { "src/pages/about.tsx": moduleSource("About", ["text-sm", "italic"]) },
        ["src/pages/home.tsx"],
      );
      const grown = withModules(
        imported,
        { "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "flex"]) },
        ["src/pages/home.tsx", "src/pages/todos.tsx"],
      );
      const used = await runChain(mode, [STARTER], [edited, imported, grown], `activate-${mode}`);
      // The import also edits a module; it builds a new compiler, which the next step takes.
      expect(used).toEqual({ discovery: 2, compiler: 1, stopped: 0, refused: 0 });
    });

    test(`${mode}: a compiler never crosses a catalog activation change`, async () => {
      // Each step's basis owns a compiler of the other activation that built only kept candidates.
      const restyled = { ...STARTER, css: RESTYLED };
      const imported = withModules(restyled, {}, ["src/pages/home.tsx"]);
      const dropped = withModules(imported, {}, []);
      const used = await runChain(mode, [STARTER], [restyled, imported, dropped], `cross-${mode}`);
      expect(used).toEqual({ discovery: 2, compiler: 0, stopped: 0, refused: 0 });
    });

    test(`${mode}: a catalog CSS mode change continues the previous step's discovery`, async () => {
      const accepted = withModules(STARTER, {}, ["src/pages/home.tsx"]);
      const edited = withModules(accepted, { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) });
      const compiled: Project = {
        ...withModules(edited, {
          "src/pages/about.tsx": moduleSource("About", ["text-sm", "underline", "italic"]),
        }),
        catalogCss: "compiled",
      };
      const grown = withModules(compiled, {
        "src/pages/todos.tsx": moduleSource("Todos", ["bg-primary", "flex"]),
      });
      const used = await runChain(mode, [accepted], [edited, compiled, grown], `css-mode-${mode}`);
      // The mode change builds a new compiler, which the next step takes.
      expect(used).toEqual({ discovery: 2, compiler: 1, stopped: 0, refused: 0 });
    });

    test(`${mode}: removing the last catalog import continues the accepted revision's discovery`, async () => {
      const accepted = withModules(STARTER, {}, ["src/pages/home.tsx"]);
      const dropped = withModules(
        accepted,
        { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) },
        [],
      );
      const grown = withModules(dropped, {
        "src/pages/todos.tsx": moduleSource("Todos", ["gap-3", "flex"]),
      });
      const used = await runChain(mode, [accepted], [dropped, grown], `deactivate-${mode}`);
      expect(used).toEqual({ discovery: 2, compiler: 1, stopped: 0, refused: 0 });
    });

    test(`${mode}: a first catalog import with a stylesheet change discovers cold`, async () => {
      const edited = withModules(STARTER, { "src/app.tsx": moduleSource("App", ["p-4", "grid"]) });
      const imported = {
        ...withModules(edited, {}, ["src/pages/home.tsx"]),
        css: RESTYLED,
      };
      const grown = withModules(imported, {
        "src/pages/about.tsx": moduleSource("About", ["text-sm", "underline", "shadow-lg"]),
      });
      const used = await runChain(mode, [STARTER], [edited, imported, grown], `restyle-${mode}`);
      expect(used).toEqual({ discovery: 1, compiler: 1, stopped: 0, refused: 0 });
    });

    test(`${mode}: an import's target moving to another module leaves its importer's evidence`, async () => {
      // The first step's catalog import continues the accepted revision's discovery. The move
      // drops the widget's classes (a new compiler); the edit after it only adds.
      const used = await runChain(mode, [STARTER], movedTargetChain(), `moved-${mode}`);
      expect(used).toEqual({ discovery: 3, compiler: 1, stopped: 0, refused: 0 });
    });

    test(`${mode}: a refused chained discovery falls back to a cold one`, async () => {
      const used = await runChain(mode, [STARTER], crudChain(), `refuse-${mode}`, {
        refuseComplete: true,
      });
      expect(used).toEqual({ discovery: 0, compiler: 2, stopped: 0, refused: 0 });
    });

    test(`${mode}: a taken compiler whose compile stops early is released`, async () => {
      // Each take stops; runChain's last check finds no prospective compiler left behind.
      const used = await runChain(mode, [STARTER], crudChain(), `stop-${mode}`, { stopTake: true });
      expect(used.stopped).toBeGreaterThan(0);
    });

    test(`${mode}: generated chains of adds, edits, deletes, catalog and stylesheet changes`, async () => {
      const total = { discovery: 0, refused: 0 };
      for (const seed of SEEDS) {
        const steps = generatedChain(seed, 8, mode);
        const used = await runChain(mode, [STARTER], steps, `gen-${mode}-${seed}`);
        total.discovery += used.discovery;
        total.refused += used.refused;
      }
      expect(total.discovery).toBeGreaterThan(0);
      if (mode === "tailwind-scanner") expect(total.refused).toBeGreaterThan(0);
    });
  }
});
