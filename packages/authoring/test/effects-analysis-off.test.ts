/**
 * `admission.effectsAnalysis: false`: publication, the accepted artifact codec and selected-image
 * re-derivation run without effects analysis. Every operation carries the open authority, and its
 * version covers its reference reach.
 */
import {
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  admitSelectedArtifactForServing,
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  releaseImageIdOfArtifact,
} from "@karst/app-host";
import * as effects from "@karst/nf-effects";
import { describe, expect, it, vi } from "vitest";

import { hashCanonicalId } from "@karst/crypto";

import { authoredRefKey, buildAuthoredIndex } from "../src/authored-index.js";
import {
  EFFECTS_ANALYSIS_OFF_LIMITATION,
  phase1AuthoredImpactMatrix,
} from "../src/authoring-impact.js";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact.js";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree.js";
import { deriveProject } from "../src/project-derive.js";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../src/project-revision-codecs.js";
import type { ProjectSnapshotV3 } from "../src/project-revision-values.js";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish.js";

vi.mock("@karst/nf-effects", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-effects")>();
  return {
    ...actual,
    analyzeProjectCallables: vi.fn(actual.analyzeProjectCallables),
    analyzeModule: vi.fn(actual.analyzeModule),
    analyzeLinkedModuleFacts: vi.fn(actual.analyzeLinkedModuleFacts),
  };
});

const PINS = { programId: "program:effects-off", activationId: "activation:effects-off" };
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const OPEN = ["reads ctx.* (envelope)", "reads db.* (envelope)", "writes db.* (envelope)"];

const SOURCES = [
  {
    path: "app/tasks.ts",
    source: `import { collection } from "karst/db";
export const Tasks = collection("tasks", { title: { type: "text" } });
`,
  },
  {
    path: "app/ops.ts",
    source: `"use interpreter";
import { find, removeMany } from "karst/db";
const label = (title: string) => title.trim();
export async function list() { "use server"; return find({ collection: "tasks", select: { title: true } }); }
export async function clear(title: string) {
  "use server";
  await removeMany({ collection: "tasks", where: { title: { equals: label(title) } } });
  return 1;
}
`,
  },
  {
    path: "app/main.tsx",
    source: `import { action } from "@solidjs/router";
import { clear } from "./ops";
export const clearAction = action(clear, "clear");
export const pingAction = action(async () => { "use server"; return 2; }, "ping");
export function App() { return <main />; }
`,
  },
];

const analyzerCalls = () =>
  [effects.analyzeProjectCallables, effects.analyzeModule, effects.analyzeLinkedModuleFacts].map(
    (spy) => vi.mocked(spy).mock.calls.length,
  );

async function published(effectsAnalysis: boolean) {
  const project = await deriveProject(SOURCES, {
    routing: undefined,
    artifactPins: PINS,
    ...(effectsAnalysis ? {} : { effectsAnalysis: false }),
  });
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      ...(effectsAnalysis ? {} : { effectsAnalysis: false as const }),
    },
    project,
    tenantId: "tenant:effects-off",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: project.serverOperations!,
      nativeSolidDataOperations: assembleNativeSolidDataOperations({
        operationReferences: project.nativeServerReferences!,
        queryReferences: project.nativeRouterQueryReferences!.serverReferences,
        queryCensus: project.nativeRouterQueries!,
        routerTree: deriveNativeRouterTreeFromWitness({
          witness: project.nativeSolidDataCompileWitness!,
          generatedRootEntrySlot: "app/main.tsx#App",
        }),
        routerActions: project.nativeRouterActions!,
      }),
    },
  });
  const bytes = encodeAcceptedServerArtifact(artifact);
  // A fresh copy: the codec returns the value it encoded for the same bytes object.
  const parsed = decodeAcceptedServerArtifact(
    Uint8Array.from(bytes),
    acceptedServerArtifactPieceSource(acceptedServerArtifactPiecesOf(bytes)),
  );
  const selected = await admitSelectedArtifactForServing({
    artifact: parsed,
    authority: {
      releaseImageId: await releaseImageIdOfArtifact(parsed),
      artifactPins: PINS,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const versions = Object.fromEntries(
    project.serverOperations!.map((row) => [row.contract.meaning, row.operationVersion]),
  );
  return { project, artifact, parsed, selected, versions };
}

describe("effects analysis off", () => {
  it("publishes, parses and re-derives without running effects analysis", async () => {
    vi.clearAllMocks();
    const on = await published(true);
    // The spies observe the analyzers: analysis on runs them (`analyzeModule` is the preview's).
    const [callables, , linked] = analyzerCalls();
    expect(callables).toBeGreaterThan(0);
    expect(linked).toBeGreaterThan(0);
    expect(on.artifact.effectsAnalysis).toBeUndefined();

    vi.clearAllMocks();
    const off = await published(false);
    expect(analyzerCalls()).toEqual([0, 0, 0]);
    expect(off.artifact.effectsAnalysis).toBe(false);
    expect(off.parsed.effectsAnalysis).toBe(false);
    expect([...off.selected.operationCatalog.keys()].sort()).toEqual(
      off.artifact.serverOperations!.map((row) => row.callableId).sort(),
    );
    for (const row of off.project.serverOperations!) {
      expect(row.contract.effects).toEqual({ direct: [], transitive: OPEN });
      expect(row.capabilityImports.map((entry) => entry.path.join("."))).toEqual([
        "auth.asSystem",
        "db",
        "me",
        "storage",
      ]);
    }
  });

  it("gives each mode its own route envelopes and operation versions", async () => {
    const on = await published(true);
    const off = await published(false);
    const envelopes = (artifact: typeof on.artifact) =>
      artifact.routes
        .filter((route) => route.envelope !== undefined)
        .map((route) => route.envelope!.effects.map(effects.renderEffect).sort());
    expect(envelopes(off.artifact).length).toBeGreaterThan(0);
    for (const envelope of envelopes(off.artifact)) expect(envelope).toEqual(OPEN);
    expect(envelopes(on.artifact).some((envelope) => envelope.join() !== OPEN.join())).toBe(true);

    expect(Object.keys(off.versions).sort()).toEqual(Object.keys(on.versions).sort());
    for (const meaning of Object.keys(on.versions)) {
      expect(off.versions[meaning]).not.toBe(on.versions[meaning]);
    }
    // Switching back gives the same versions: each mode's are a function of the source.
    expect((await published(true)).versions).toEqual(on.versions);
    expect((await published(false)).versions).toEqual(off.versions);
  });

  it("versions each operation by its reference reach", async () => {
    const versions = async (ops: string) => {
      const project = await deriveProject(
        SOURCES.map((file) => (file.path === "app/ops.ts" ? { ...file, source: ops } : file)),
        { routing: undefined, artifactPins: PINS, effectsAnalysis: false },
      );
      return Object.fromEntries(
        project.serverOperations!.map((row) => [row.contract.meaning, row.operationVersion]),
      );
    };
    const ops = SOURCES[1]!.source;
    const base = await versions(ops);
    expect(Object.keys(base).sort()).toEqual(["clear", "pingAction"]);
    // `clear` reaches `label`; the inline `ping` reaches nothing in this module.
    const reached = await versions(ops.replace("title.trim()", "title.trimEnd()"));
    expect(reached.clear).not.toBe(base.clear);
    expect(reached.pingAction).toBe(base.pingAction);
    // A declaration nothing reaches leaves every version.
    expect(await versions(`${ops}const unused = 1;\n`)).toEqual(base);
    // A nameless statement that writes into a holder `clear` reaches is in its reach.
    const held = ops.replace(
      "const label = (title: string) => title.trim();",
      "const labels = new Map<string, (title: string) => string>();\n" +
        'const label = (title: string) => labels.get("trim")!(title);',
    );
    const filled = await versions(`${held}labels.set("trim", (title) => title.trim());\n`);
    const refilled = await versions(`${held}labels.set("trim", (title) => title.trimEnd());\n`);
    expect(refilled.clear).not.toBe(filled.clear);
    expect(refilled.pingAction).toBe(filled.pingAction);
  });

  it("changes a version only for the operations whose reach an edit touches, across modules", async () => {
    const HELPERS = `export function trim(title: string) { return title.trim(); }
export function upper(title: string) { return title.toUpperCase(); }
`;
    const files: Record<string, string> = {
      "app/tasks.ts": SOURCES[0]!.source,
      "app/helpers.ts": HELPERS,
      "app/label.ts": `import { trim } from "./helpers";
export function label(title: string) { return trim(title); }
`,
      "app/registry.ts": `export const handlers = new Map<string, (title: string) => string>();
export function register(name: string, handler: (title: string) => string) { handlers.set(name, handler); }
`,
      "app/ops.ts": `import { trim, upper } from "./helpers";
import { label } from "./label";
import { handlers } from "./registry";
export async function direct(title: string) { "use server"; return trim(title); }
export async function transitive(title: string) { "use server"; return label(title); }
export async function other(title: string) { "use server"; return upper(title); }
export async function held(title: string) { "use server"; return handlers.get("x")?.(title) ?? title; }
`,
      "app/main.tsx": `import { action } from "@solidjs/router";
import { direct, held, other, transitive } from "./ops";
export const directAction = action(direct, "direct");
export const transitiveAction = action(transitive, "transitive");
export const otherAction = action(other, "other");
export const heldAction = action(held, "held");
export function App() { return <main />; }
`,
    };
    const versions = async (changed: Readonly<Record<string, string>>) => {
      const project = await deriveProject(
        Object.entries({ ...files, ...changed }).map(([path, source]) => ({ path, source })),
        { routing: undefined, artifactPins: PINS, effectsAnalysis: false },
      );
      return Object.fromEntries(
        project.serverOperations!.map((row) => [row.contract.meaning, row.operationVersion]),
      );
    };
    const changedOf = (
      base: Readonly<Record<string, string>>,
      next: Readonly<Record<string, string>>,
    ) => Object.keys(base).filter((meaning) => next[meaning] !== base[meaning]);
    const base = await versions({});
    expect(Object.keys(base).sort()).toEqual(["direct", "held", "other", "transitive"]);
    // `trim` is mentioned by `direct`, and by `transitive` through `label` in another module.
    expect(
      changedOf(
        base,
        await versions({ "app/helpers.ts": HELPERS.replace("title.trim()", "title.trimEnd()") }),
      ).sort(),
    ).toEqual(["direct", "transitive"]);
    expect(
      changedOf(
        base,
        await versions({
          "app/helpers.ts": HELPERS.replace("title.toUpperCase()", "title.toLowerCase()"),
        }),
      ),
    ).toEqual(["other"]);
    // A new module that writes into the holder `held` reads changes `held`, though `held` reads
    // no module the edit touched.
    expect(
      changedOf(
        base,
        await versions({
          "app/fill.ts": `import { register } from "./registry";
register("x", (title) => title.trim());
`,
        }),
      ),
    ).toEqual(["held"]);
  });

  it("leaves a preview's signature cells unknown under a limitation that opens no gap", async () => {
    const seed = new TextEncoder().encode("effects-analysis-off");
    const snapshot: ProjectSnapshotV3 = {
      revision: 3,
      accepted: {
        acceptedRevisionId: hashCanonicalId("apr2_b3:", seed),
        acceptedRecordId: hashCanonicalId("aprr3_b3:", seed),
      },
      head: {
        sessionId: "effects-analysis-off",
        walEpoch: "effects-analysis-off",
        seq: 0,
        projectId: hashCanonicalId("npr2_b3:", seed),
      },
      derivationContextId: hashCanonicalId("dc1_b3:", seed),
    };
    const project = await deriveProject(SOURCES, {
      routing: undefined,
      artifactPins: PINS,
      effectsAnalysis: false,
    });
    const index = buildAuthoredIndex(project, snapshot);
    const matrix = phase1AuthoredImpactMatrix(index, project, null, { has: () => false });
    const clear = index
      .list()
      .find((entry) => entry.ref.kind === "module-declaration" && entry.ref.name === "clear")!.ref;
    for (const axis of ["reads", "writes", "effects", "policy"] as const) {
      const cell = matrix.cells.find(
        (row) => authoredRefKey(row.subject) === authoredRefKey(clear) && row.axis === axis,
      )!;
      expect(cell.knowledge.precision).toBe("unknown");
      expect("gaps" in cell.knowledge ? cell.knowledge.gaps : []).toEqual([]);
      expect(JSON.stringify(cell)).toContain(EFFECTS_ANALYSIS_OFF_LIMITATION.id);
    }
  });
});
