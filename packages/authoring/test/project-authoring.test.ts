import { hashCanonicalId } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { analyzeModule, type ModuleEffects } from "@karst/nf-effects";
import {
  AUTHORED_DECLARATION_KINDS,
  type AuthoredDeclarationKind,
  type NormNode,
} from "@karst/nf-core";
import { ComponentDecl } from "@karst/nf-core/nodes";
import { projectSourceContentId } from "@karst/atlas";
import {
  BODY_BEHAVIORAL_IMPACT_AXES,
  __testFinalizeWithMutatedDraft,
  PHASE_1_COMPONENT_BODY_LIMITATION,
  PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION,
  PHASE_1_IMPACT_PROVIDER,
  PHASE_1_MEMBER_CALLEE_LIMITATION,
  PHASE_1_POLICY_LIMITATION,
  PHASE_1_SERVER_OPERATION_SIGNATURE_LIMITATION,
  analyzeAuthoredImpact,
  authoredImpactDelta,
  buildAuthoredImpactModel,
  executableBodyDisposition,
  IMPACT_COVERAGE_DEFAULT,
  expandImpactCoverage,
  impactSideGaps,
  impactGapId,
  impactMayTargetContains,
  phase1AuthoredImpactMatrix,
  seedWalkCoverage,
  type AuthoredImpactMatrixV1,
  type SeedWalkCoverage,
} from "../src/authoring-impact";
import { serveImpactDelta } from "../src/authoring-impact-serve";
import {
  diagnosticGuideCodesV1,
  diagnosticGuideStopsV1,
  withDiagnosticGuideV1,
} from "../../authoring-surface/src/diagnostic-guide";
import { registeredDiagnosticGuide } from "../../authoring-surface/src/serving";
import { authoredRefKey, buildAuthoredIndex } from "../src/authored-index";
import { deriveProject } from "../src/project-derive";
import { analysisImportAuthoritiesOf } from "../src/publish";
import {
  IMPACT_AXES,
  IMPACT_MODEL_TAG,
  type AnsweredImpactReportV1,
  type AuthoredRef,
  type AuthoredSiteKind,
  type ImpactAxis,
  type ImpactGapV1,
  type ImpactMayTargetDomainV1,
  type ImpactReportV1,
  type ImpactSubjectCoverageV1,
  type PossibleRelationV1,
  type PresentRelationV1,
} from "../src/project-authoring-contracts";
import type { ProjectSnapshotV3 } from "../src/project-revision-values.js";

/**
 * Apply/submit compiles on accept, so those sessions take an injected tenant.
 * Preview-only and construction-refusal fixtures stay tenantless.
 */
const NATIVE_ARTIFACT_PINS = Object.freeze({
  programId: "project-authoring-fixture-program",
  activationId: "project-authoring-fixture-activation",
});
/**
 * An explicitly empty catalog roster. Omitting it is a producer fault.
 */
const EXPLICITLY_EMPTY_METHOD_CATALOG = Object.freeze({
  has: () => false,
});

const HELLO_WORLD_SOURCE = `export function HelloScreen(props: {}) {
  return <span>Hello World</span>;
}
const root = <HelloScreen />;
`;

const EXHAUSTIVE_INDEX_SOURCE = `import { createEffect, createMemo, createSignal } from "solid-js";
import { action, query } from "@solidjs/router";

import { collection, find } from "karst/db";

export const [count, setCount] = createSignal(0);
export const doubled = createMemo(() => count() * 2);
export const watcher = createEffect(() => { doubled(); });
export const Task = collection("task", { title: { type: "text" }, createdAt: { type: "number" }, done: { type: "boolean" } });
export function increment() { setCount(count() + 1); }
export class Tally { value = 0; bump() { this.value++; return this.value; } }
export enum Tone { Low, High }
export async function save(value: string): Promise<string> {
  "use server";
  return value;
}
export async function list(done: boolean): Promise<readonly { id: string; createdAt: number | null; done: boolean | null }[]> {
  "use server";
  return find({ collection: "task", sort: ["createdAt", "id"] });
}
export const todos = query(list, "todos");
export const saveAction = action(save);
export function Dashboard(props: {}) {
  const [local, setLocal] = createSignal(0);
  const localDouble = createMemo(() => local() * 2);
  const localEffect = createEffect(() => { localDouble(); });
  function localIncrement() { setLocal(local() + 1); }
  return <button onTap={localIncrement}>Rows</button>;
}
const root = <button onTap={increment} />;
`;

const TODO_SHAPED_SOURCES = [
  {
    path: "app/main.tsx",
    source: `
import { createEffect, createMemo } from "solid-js";
import { collection, find } from "karst/db";
import { query } from "@solidjs/router";
export const Todo = collection("todo", { title: { type: "text" }, done: { type: "boolean" } });
export async function createTodo(title: string): Promise<string> {
  "use server";
  return title;
}
export async function listTodos(done: boolean): Promise<readonly { id: string; title: string | null; done: boolean | null }[]> {
  "use server";
  return find({ collection: "todo", sort: ["title", "id"] });
}
export const todos = query(listTodos, "todos");
export function TodoApp(props: {}) {
  const rows = createMemo(() => [{ title: "First" }]);
  const remaining = createMemo(() => rows().length);
  const watcher = createEffect(() => { remaining(); });
  function titles() { return rows().map((todo) => todo.title); }
  return <span>{remaining()}</span>;
}
const root = <TodoApp />;
`,
  },
];

async function realEffects(project: Awaited<ReturnType<typeof deriveProject>>) {
  return new Map(
    project.files.map((file) => {
      const authorities = analysisImportAuthoritiesOf(project, file.path, file.imports);
      const authorityLocals = new Set([
        ...authorities.capabilityImports.map((binding) => binding.local),
        ...authorities.tableImports.map((binding) => binding.local),
        ...authorities.drizzleOperatorImports.map((binding) => binding.local),
      ]);
      return [
        file.path,
        analyzeModule(file.module.nf, {
          foreignImports: file.imports.filter((binding) => !authorityLocals.has(binding.local)),
          capabilityImports: authorities.capabilityImports,
          tableImports: authorities.tableImports,
          drizzleOperatorImports: authorities.drizzleOperatorImports,
        }),
      ] as const;
    }),
  );
}

async function producerFixture(
  files: readonly { readonly path: string; readonly source: string }[],
) {
  const project = await deriveProject(files, {
    routing: undefined,
    ...(files.some((file) => file.source.includes("@solidjs/router"))
      ? { artifactPins: NATIVE_ARTIFACT_PINS }
      : undefined),
  });
  const snapshot = indexSnapshot(project.id);
  const index = buildAuthoredIndex(project, snapshot);
  const matrix = phase1AuthoredImpactMatrix(
    index,
    project,
    await realEffects(project),
    EXPLICITLY_EMPTY_METHOD_CATALOG,
  );
  const declaration = (name: string): AuthoredRef =>
    index.list().find((row) => row.ref.kind === "module-declaration" && row.ref.name === name)!.ref;
  return { project, snapshot, index, matrix, declaration };
}

test("the impact producer refuses an omitted catalog roster", async () => {
  const project = await deriveProject(TODO_SHAPED_SOURCES, {
    routing: undefined,
    artifactPins: NATIVE_ARTIFACT_PINS,
  });
  const index = buildAuthoredIndex(project, indexSnapshot(project.id));
  const effects = await realEffects(project);
  // Omission is a producer fault, while an explicitly empty roster is accepted.
  expect(() =>
    (phase1AuthoredImpactMatrix as unknown as (...args: readonly unknown[]) => unknown)(
      index,
      project,
      effects,
    ),
  ).toThrow(/without a catalog roster/);
  expect(() =>
    phase1AuthoredImpactMatrix(index, project, effects, EXPLICITLY_EMPTY_METHOD_CATALOG),
  ).not.toThrow();
});

const SUBMISSION_INDEX_SOURCE = `import { createSignal } from "solid-js";
import { action } from "@solidjs/router";

export async function save(value: string): Promise<string> {
  "use server";
  return value;
}
export const saveAction = action(save);
export function Editor(props: {}) {
  const [local, setLocal] = createSignal("");
  function failed() { setLocal("failed"); }
  return <span>{local()}</span>;
}
const root = <Editor />;
`;

const NESTED_SITES_SOURCE = `import { createMemo, createSignal, Show, For } from "solid-js";

export function Panel(props: {}) {
  const [ready, setReady] = createSignal(true);
  const items = createMemo(() => ["one"]);
  return (
    <section id="panel/root">
      <Show id="show/root" when={ready()} fallback={<span id="fallback/one">none</span>}>
        <For id="for/root" each={items()} keyed={(item) => item}>
          {(item) => <span id="item/row">{item}</span>}
        </For>
      </Show>
    </section>
  );
}
const root = <Panel />;
`;

const E = new TextEncoder();

function indexSnapshot(projectId: string): ProjectSnapshotV3 {
  return Object.freeze({
    revision: 3,
    accepted: Object.freeze({
      acceptedRevisionId: hashCanonicalId("apr2_b3:", E.encode(`accepted:${projectId}`)),
      acceptedRecordId: hashCanonicalId("aprr3_b3:", E.encode(`record:${projectId}`)),
    }),
    head: Object.freeze({
      sessionId: "authoring-index-session",
      walEpoch: "authoring-index-epoch",
      seq: 0,
      projectId: hashCanonicalId("npr2_b3:", E.encode(projectId)),
    }),
    derivationContextId: hashCanonicalId("dc1_b3:", E.encode("authoring-index-context")),
  });
}

describe("authored index list", () => {
  test("indexes accepted global CSS as whole-file subjects", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: HELLO_WORLD_SOURCE,
      },
    ]);
    const css = Object.freeze({
      path: "styles/theme.css",
      contentId: await projectSourceContentId(E.encode(":root { --accent: rebeccapurple; }\n")),
    });
    const index = buildAuthoredIndex(project, indexSnapshot(project.id), [css]);
    const ref = Object.freeze({ kind: "file" as const, path: css.path });
    const listed = index.list();
    const cssEntry = listed.find(
      (candidate) => authoredRefKey(candidate.ref) === authoredRefKey(ref),
    );

    expect(cssEntry).toMatchObject({
      ref,
      family: "file",
      parent: { kind: "project" },
      objectRevision: css.contentId,
    });
    expect(
      listed.some(
        (candidate) =>
          candidate.parent !== undefined &&
          authoredRefKey(candidate.parent) === authoredRefKey(ref),
      ),
    ).toBe(false);
  });

  test("lists HelloScreen as a component; module-scope JSX is an ordinary value", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: HELLO_WORLD_SOURCE,
      },
    ]);
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const listed = index.list();
    const hello = listed.find(
      (entry) =>
        entry.family === "component" &&
        entry.ref.kind === "module-declaration" &&
        entry.ref.name === "HelloScreen",
    );
    const helloSite = listed.find(
      (entry) =>
        entry.family === "element" &&
        entry.ref.kind === "site" &&
        entry.owner?.kind === "module-declaration" &&
        entry.owner.name === "HelloScreen",
    );

    expect(hello).toBeDefined();
    expect(helloSite).toBeDefined();
    // `const root = <HelloScreen />` declares no authored object: neither the const nor its
    // module-scope element is listed.
    expect(JSON.stringify(listed.map((entry) => [entry.ref, entry.owner]))).not.toContain('"root"');
    expect(listed.some((entry) => JSON.stringify(entry.ref).includes("Witness"))).toBe(false);
  });

  test("lists native module actions as server operations", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: SUBMISSION_INDEX_SOURCE,
        },
      ],
      { routing: undefined, artifactPins: NATIVE_ARTIFACT_PINS },
    );
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const listed = index.list();
    const moduleAction = listed.find(
      (entry) =>
        entry.family === "server-operation" &&
        entry.ref.kind === "module-declaration" &&
        entry.ref.name === "saveAction",
    );
    expect(moduleAction).toMatchObject({ family: "server-operation" });
  });

  test("lists explicit elements below every non-Element intermediate", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: NESTED_SITES_SOURCE,
      },
    ]);
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const siteIds = index
      .list()
      .filter((entry) => entry.family === "element" && entry.ref.kind === "site")
      .map((entry) => (entry.ref.kind === "site" ? entry.ref.siteId : ""));

    expect(siteIds).toEqual(["s4", "s5", "s6", "s7", "s8"]);
  });

  test("derives the declaration-family conformance table from the exported roster", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: EXHAUSTIVE_INDEX_SOURCE,
        },
      ],
      { routing: undefined, artifactPins: NATIVE_ARTIFACT_PINS },
    );
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const listed = index.list();
    const table = AUTHORED_DECLARATION_KINDS.map((kind) => ({
      kind,
      rows: listed.filter((entry) => entry.family === kind),
    }));

    expect(table.map((row) => row.kind)).toEqual([...AUTHORED_DECLARATION_KINDS]);
    for (const row of table) {
      expect(row.rows.length, `missing authored family ${row.kind}`).toBeGreaterThan(0);
    }
  });

  test("returns a coded internal error when an accepted declaration family lacks a classification", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function Card(props: {}) {\n  const [count, setCount] = createSignal(0);\n  return <span>x</span>;\n}\n`,
      },
    ]);
    const file = project.files[0]!;
    const component = file.module.componentNodes.get("Card")!.nf;
    if (!ComponentDecl.is(component)) throw new Error("expected ComponentDecl");
    const body = ComponentDecl.body(component);
    const unknownBody = {
      ...body.children[0]!,
      kind: "FutureAuthoredDecl",
    } as unknown as NormNode;
    const unknownBlock = {
      ...body,
      children: [unknownBody, ...body.children.slice(1)],
    } as NormNode;
    const unknownComponent = {
      ...component,
      children: component.children.map((child, index) =>
        index === ComponentDecl.slots.body ? unknownBlock : child,
      ),
    } as NormNode;
    const unknownModule = {
      ...file.module.nf,
      children: [unknownComponent],
    } as NormNode;
    const malformedProject = {
      ...project,
      files: [
        {
          ...file,
          module: {
            ...file.module,
            nf: unknownModule,
            componentNodes: new Map([
              [
                "Card",
                {
                  ...file.module.componentNodes.get("Card")!,
                  nf: unknownComponent,
                },
              ],
            ]),
          },
        },
      ],
    };

    expect(() => buildAuthoredIndex(malformedProject, indexSnapshot(project.id))).toThrow(
      expect.objectContaining({ code: "KST_INTERNAL_FAULT", fault: "system" }),
    );
  });

  test("lists source-roster component bodies and bindings under their owner", async () => {
    const project = await deriveProject(
      [
        {
          path: "app/main.tsx",
          source: EXHAUSTIVE_INDEX_SOURCE,
        },
      ],
      { routing: undefined, artifactPins: NATIVE_ARTIFACT_PINS },
    );
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const expectedBodyExposure = new Map([
      ["local", "signal"],
      ["localDouble", "createMemo"],
      ["localEffect", "effect"],
      ["localIncrement", "fn"],
    ] as const);
    const componentRows = index
      .list()
      .filter(
        (entry) =>
          entry.ref.kind === "component-declaration" && entry.ref.component === "Dashboard",
      );
    expect(componentRows).toHaveLength(expectedBodyExposure.size);
    for (const [name, family] of expectedBodyExposure) {
      expect(
        componentRows.find(
          (entry) => entry.ref.kind === "component-declaration" && entry.ref.name === name,
        ),
      ).toMatchObject({
        family,
        owner: { kind: "module-declaration", name: "Dashboard" },
      });
    }

    const families = new Set<AuthoredDeclarationKind>([
      "signal",
      "createMemo",
      "effect",
      "fn",
      "bind",
    ]);
    const rows = index
      .list()
      .filter(
        (entry) =>
          families.has(entry.family as AuthoredDeclarationKind) &&
          (entry.ref.kind === "component-declaration" || entry.ref.kind === "site"),
      );

    expect(new Set(rows.map((entry) => entry.family))).toEqual(families);
    expect(
      rows.some(
        (entry) =>
          entry.family === "bind" &&
          entry.owner?.kind === "module-declaration" &&
          entry.owner.name === "Dashboard",
      ),
    ).toBe(true);
  });

  test("is immutable and resolves targets to the same canonical entry", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: HELLO_WORLD_SOURCE,
      },
    ]);
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const listed = index.list();
    const root = listed.find(
      (entry) => entry.ref.kind === "module-declaration" && entry.ref.name === "HelloScreen",
    )!;

    expect(Object.isFrozen(index)).toBe(true);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(root)).toBe(true);
    expect(index.resolve(root.ref)).toBe(root);
    expect(() => (listed as unknown as unknown[]).push({})).toThrow(TypeError);
  });
});

describe("project-wide authored impact", () => {
  const sources = [
    {
      path: "app/main.tsx",
      source: `import { helper } from "./helper";\nexport function entry() { return helper(); }\n`,
    },
    {
      path: "app/helper.tsx",
      source: `export function helper() { return 1; }\nexport function tail() { return helper(); }\n`,
    },
  ] as const;

  async function impactFixture() {
    const project = await deriveProject(sources);
    const snapshot = indexSnapshot(project.id);
    const index = buildAuthoredIndex(project, snapshot);
    const declarations = index.list().filter((entry) => entry.ref.kind === "module-declaration");
    const entry = declarations.find(
      (row) => row.ref.kind === "module-declaration" && row.ref.name === "entry",
    )!;
    const helper = declarations.find(
      (row) => row.ref.kind === "module-declaration" && row.ref.name === "helper",
    )!;
    const tail = declarations.find(
      (row) => row.ref.kind === "module-declaration" && row.ref.name === "tail",
    )!;
    return { project, snapshot, index, entry, helper, tail };
  }

  /* ---------------------------------------------------------------------- */
  /* Shared readers over the subject-by-axis matrix                          */
  /* ---------------------------------------------------------------------- */

  const cellKeyOf = (subject: AuthoredRef, axis: ImpactAxis) =>
    `${authoredRefKey(subject)} ${axis}`;

  function cellFor(
    matrix: AuthoredImpactMatrixV1,
    subject: AuthoredRef,
    axis: ImpactAxis,
  ): ImpactSubjectCoverageV1 {
    const key = cellKeyOf(subject, axis);
    const found = matrix.cells.find((cell) => cellKeyOf(cell.subject, cell.axis) === key);
    if (found === undefined) throw new Error(`no impact cell for ${key}`);
    return found;
  }

  /** Every relation on one axis, flattened back to the (from, to) shape edges carry. */
  function relationRows(matrix: AuthoredImpactMatrixV1, axis: ImpactAxis) {
    return matrix.cells
      .filter((cell) => cell.axis === axis)
      .flatMap((cell) =>
        cell.knowledge.relations.map((relation) => ({
          from: cell.subject,
          to: relation.to,
          reason: relation.reason,
          certainty: relation.certainty,
        })),
      );
  }

  function gapRows(matrix: AuthoredImpactMatrixV1, axis?: ImpactAxis): readonly ImpactGapV1[] {
    return matrix.cells
      .filter((cell) => axis === undefined || cell.axis === axis)
      .flatMap((cell) => (cell.knowledge.precision === "unknown" ? [...cell.knowledge.gaps] : []));
  }

  function answered(result: ImpactReportV1): AnsweredImpactReportV1 {
    if (result.kind !== "report") {
      throw new Error(`impact refused: ${result.diagnostics[0]?.message ?? "no diagnostic"}`);
    }
    return result;
  }

  const TEST_PROVIDER = Object.freeze({
    providerId: "test-provider",
    providerRevision: 1,
    evidenceRevision: 1,
    algorithmRevision: 1,
  });

  /** A total all-exact-empty matrix: every model test starts from a valid join. */
  function emptyMatrix(index: ReturnType<typeof buildAuthoredIndex>): AuthoredImpactMatrixV1 {
    return Object.freeze({
      modelTag: IMPACT_MODEL_TAG,
      provider: TEST_PROVIDER,
      mayTarget: Object.freeze({ kind: "project" as const }),
      declaredLimitations: Object.freeze([]),
      cells: Object.freeze(
        index.impactSeeds().flatMap((seed) =>
          IMPACT_AXES.map((axis): ImpactSubjectCoverageV1 =>
            Object.freeze({
              subject: seed.ref,
              axis,
              knowledge: Object.freeze({ precision: "exact", relations: Object.freeze([]) }),
            }),
          ),
        ),
      ),
    });
  }

  function withCells(
    matrix: AuthoredImpactMatrixV1,
    ...overrides: readonly ImpactSubjectCoverageV1[]
  ): AuthoredImpactMatrixV1 {
    const replaced = new Set(overrides.map((cell) => cellKeyOf(cell.subject, cell.axis)));
    return Object.freeze({
      ...matrix,
      cells: Object.freeze([
        ...matrix.cells.filter((cell) => !replaced.has(cellKeyOf(cell.subject, cell.axis))),
        ...overrides,
      ]),
    });
  }

  function testGap(
    subject: AuthoredRef,
    axis: ImpactAxis,
    phase: "population" | "observation" | "resolution" | "provider",
    reason: string,
  ): ImpactGapV1 {
    return Object.freeze({
      id: impactGapId(subject, axis, phase, reason),
      subject,
      axis,
      phase,
      diagnostic: Object.freeze({
        code: "KST_INTERNAL_FAULT",
        fault: "system" as const,
        message: reason,
        repair: Object.freeze({ id: "report-system-fault" }),
      }),
    });
  }

  function presentRelation(to: AuthoredRef, reason: string): PresentRelationV1 {
    return Object.freeze({ certainty: "present", to, reason });
  }

  function possibleRelation(to: AuthoredRef, reason: string): PossibleRelationV1 {
    return Object.freeze({ certainty: "possible", to, reason });
  }

  /* ---------------------------------------------------------------------- */
  /* Step 2 — the total subject-by-axis join                                 */
  /* ---------------------------------------------------------------------- */

  test("impact provider emits exactly one cell per impact seed per axis", async () => {
    const { index, matrix } = await producerFixture(sources);
    const seeds = index.impactSeeds();
    expect(matrix.modelTag).toBe(IMPACT_MODEL_TAG);
    expect(matrix.provider).toEqual(PHASE_1_IMPACT_PROVIDER);
    expect(matrix.cells).toHaveLength(seeds.length * IMPACT_AXES.length);
    const keys = matrix.cells.map((cell) => cellKeyOf(cell.subject, cell.axis));
    expect(new Set(keys).size).toBe(keys.length);
    const expected = seeds.flatMap((seed) => IMPACT_AXES.map((axis) => cellKeyOf(seed.ref, axis)));
    expect([...keys].sort()).toEqual([...expected].sort());
    expect(buildAuthoredImpactModel(index, matrix).ok).toBe(true);
  });

  test("declares an unconditional analyzer limitation ONCE, not per subject per axis", async () => {
    // `ModuleEffects` cannot analyze ANY component body — the degrade is unconditional
    // for every component subject on all five body-behavioural axes. That is a property
    // of the analyzer, not news about a subject, so minting one gap per subject per axis
    // makes the payload grow with the product while saying the same sentence every time,
    // and it drowns the confirmation gate: `impact-gaps-relevant` fired on a hello world.
    // The limitation is DECLARED once and the cells REFERENCE it — still `unknown`, so
    // no cell becomes a false empty.
    const { matrix } = await producerFixture([
      {
        path: "app/main.tsx",
        source:
          // Keep this fixture focused on the component-body limitation. Element sites
          // inside component bodies are not source-roster sites, so including them
          // would add an unrelated instantiation resolution gap to one component.
          "export function Alpha(props: {}) {\n  return null;\n}\n" +
          "export function Beta(props: {}) {\n  return null;\n}\n",
      },
    ]);

    // PREMISE, asserted rather than assumed: this fixture really does author two
    // COMPONENTS. If it authored plain functions the disposition would be `walk-calls`,
    // no component-boundary degrade would run, and every assertion below would pass
    // vacuously at zero.
    const componentNames = new Set(
      matrix.cells
        .filter(
          (cell) =>
            cell.subject.kind === "module-declaration" &&
            cell.subject.declarationKind === "component",
        )
        .map((cell) => (cell.subject.kind === "module-declaration" ? cell.subject.name : "")),
    );
    expect([...componentNames].sort()).toEqual(["Alpha", "Beta"]);

    const byLimitation = matrix.cells.filter(
      (cell) =>
        cell.knowledge.precision === "unknown" && cell.knowledge.cause === "declared-limitation",
    );
    // Two components; each degrades on every body-behavioural axis PLUS `references`,
    // which the body degradation projects into. Asserted as the axis SET rather than a
    // count, so a projection that silently stops firing names the axis it dropped
    // instead of just moving a number.
    expect(new Set(byLimitation.map((cell) => cell.axis))).toEqual(
      new Set([...BODY_BEHAVIORAL_IMPACT_AXES, "references"]),
    );
    expect(byLimitation.length).toBe(2 * (BODY_BEHAVIORAL_IMPACT_AXES.length + 1));
    for (const cell of byLimitation) {
      expect(cell.knowledge.precision).toBe("unknown");
      if (cell.knowledge.precision !== "unknown") continue;
      expect(cell.knowledge.limitations.length).toBeGreaterThan(0);
    }
    // …and ONE declaration serves all of them, carrying the diagnostic and the domain
    // that were previously copied into every gap.
    expect(matrix.declaredLimitations).toHaveLength(1);
    const [limitation] = matrix.declaredLimitations;
    expect(limitation.diagnostic.code).toBe("KST_IMPACT_EVIDENCE_INCOMPLETE");
    expect(limitation.diagnostic.fault).toBe("system");
    for (const cell of byLimitation) {
      if (cell.knowledge.precision !== "unknown") continue;
      expect(cell.knowledge.limitations).toContain(limitation.id);
    }

    // THE JOIN. `axes` is a claim about which cells may cite this limitation, and it
    // shipped false once: it declared the five body axes while the `references`
    // projection cited it from a sixth. Assert the claim against the citing cells, not
    // against a transcribed list.
    for (const cell of byLimitation) {
      expect(limitation.axes).toContain(cell.axis);
    }
    expect(new Set(limitation.axes)).toEqual(new Set(byLimitation.map((cell) => cell.axis)));
    // The message must not open with one axis' name while spanning several.
    expect(limitation.diagnostic.message).not.toMatch(/^references /);
  });

  test("a product-shaped project declares its limitations instead of minting a gap per subject", async () => {
    // Measured on the v0.1 agent-shell todo app: ~250 gaps in ONE prepare response, of
    // which the overwhelming majority were four sentences repeated per subject. A
    // limitation that holds over a subject CLASS says nothing about this change.
    const { index, matrix, declaration } = await producerFixture(TODO_SHAPED_SOURCES);
    const validation = buildAuthoredImpactModel(index, matrix);
    const validationMessage = validation.ok
      ? "product-shaped impact matrix validates"
      : validation.diagnostics.map((diagnostic) => diagnostic.message).join("\n");
    expect(validation.ok, validationMessage).toBe(true);

    const gapReasons = matrix.cells.flatMap((cell) =>
      cell.knowledge.precision === "unknown" ? cell.knowledge.gaps : [],
    );
    for (const banned of [
      ["describe no component-body signature for"],
      ["ModuleEffects for", " omit "],
      ["contains Member callee"],
      ["has no addressable source"],
    ]) {
      expect(
        gapReasons.filter((gap) =>
          banned.every((fragment) => gap.diagnostic.message.includes(fragment)),
        ),
      ).toEqual([]);
    }
    // …and the classes are still REPORTED, just once each.
    for (const limitationId of [
      PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION.id,
      PHASE_1_MEMBER_CALLEE_LIMITATION.id,
    ]) {
      expect(
        matrix.declaredLimitations.filter(({ id }) => id === limitationId),
        limitationId,
      ).toHaveLength(1);
    }

    const componentDeclaration = (name: string): AuthoredRef =>
      index
        .impactSeeds()
        .find((seed) => seed.ref.kind === "component-declaration" && seed.ref.name === name)!.ref;
    const projectionProbes = [
      {
        subject: componentDeclaration("remaining"),
        limitation: PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION,
      },
      {
        subject: componentDeclaration("titles"),
        limitation: PHASE_1_MEMBER_CALLEE_LIMITATION,
      },
    ] as const;
    for (const { subject, limitation } of projectionProbes) {
      const references = cellFor(matrix, subject, "references").knowledge;
      expect(references.precision, limitation.diagnostic.message).toBe("unknown");
      if (references.precision !== "unknown") continue;
      expect(references.limitations, limitation.diagnostic.message).toContain(limitation.id);
    }
    expect(cellFor(matrix, declaration("createTodo"), "references").knowledge.precision).toBe(
      "exact",
    );
    // `createTodo` has its signature: `policy` cites the policy limitation, which
    // `references` does not inherit.
    expect(cellFor(matrix, declaration("createTodo"), "policy").knowledge).toMatchObject({
      precision: "unknown",
      gaps: [],
      limitations: [PHASE_1_POLICY_LIMITATION.id],
    });
    expect(matrix.declaredLimitations).not.toContainEqual(
      expect.objectContaining({ id: PHASE_1_SERVER_OPERATION_SIGNATURE_LIMITATION.id }),
    );
  });

  test("a gap does not carry the domain constant or restate its own message", async () => {
    const { matrix } = await producerFixture(TODO_SHAPED_SOURCES);
    const gaps = matrix.cells.flatMap((cell) =>
      cell.knowledge.precision === "unknown" ? cell.knowledge.gaps : [],
    );
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) {
      // The domain is identical in every gap; it belongs to the report, not the member.
      expect(gap).not.toHaveProperty("mayTarget");
      // `repair.params.reason` was a verbatim copy of `diagnostic.message`.
      expect(JSON.stringify(gap.diagnostic.repair?.params ?? {})).not.toContain(
        gap.diagnostic.message,
      );
    }
  });

  test("elides only default coverage cells, and expansion is lossless", async () => {
    // The elision's control. Serving fewer cells is only honest if the omitted ones are
    // reconstructible, so this asserts the round trip rather than the saving: expanding
    // the served report must reproduce the total matrix cell for cell, and the cells it
    // omitted must all have been the declared default.
    const { index, matrix, snapshot } = await producerFixture([
      {
        path: "app/main.tsx",
        source:
          "export function Alpha(props: {}) {\n  return <main>a</main>;\n}\n" +
          "export function peer() { return 1; }\n",
      },
    ]);
    const built = buildAuthoredImpactModel(index, matrix);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const report = built.model.analyze({
      snapshot,
      roots: [{ kind: "project" }],
      direction: "both",
      depth: "transitive",
      axes: [...IMPACT_AXES] as [ImpactAxis, ...ImpactAxis[]],
    });
    expect(report.kind).toBe("report");
    if (report.kind !== "report") return;

    const expanded = expandImpactCoverage(report);
    expect(expanded).toEqual(built.model.cells());
    // Nothing served is the default — otherwise the elision is not doing its job…
    expect(
      report.coverage.every(
        (cell) =>
          !(
            cell.knowledge.precision === "exact" &&
            cell.knowledge.relations.length === 0 &&
            cell.knowledge.nonAuthored === undefined
          ),
      ),
    ).toBe(true);
    // …and everything omitted IS the default, which is what makes omission honest.
    const served = new Set(
      report.coverage.map((cell) => `${authoredRefKey(cell.subject)}/${cell.axis}`),
    );
    for (const cell of expanded) {
      if (served.has(`${authoredRefKey(cell.subject)}/${cell.axis}`)) continue;
      expect(cell.knowledge).toEqual(IMPACT_COVERAGE_DEFAULT);
    }
    expect(report.coverage.length).toBeLessThan(expanded.length);
  });

  test("impact model refuses a missing, duplicate, or foreign cell as a system fault", async () => {
    const { index, matrix } = await producerFixture(sources);
    const foreignSubject: AuthoredRef = Object.freeze({
      kind: "module-declaration",
      path: "app/main.tsx",
      declarationKind: "fn",
      name: "ghost",
    });
    const mutations: readonly (readonly [string, AuthoredImpactMatrixV1, string])[] = [
      ["missing", Object.freeze({ ...matrix, cells: matrix.cells.slice(1) }), "missing cell"],
      [
        "duplicate",
        Object.freeze({ ...matrix, cells: [...matrix.cells, matrix.cells[0]!] }),
        "duplicate cell",
      ],
      [
        "foreign",
        Object.freeze({
          ...matrix,
          cells: [
            ...matrix.cells,
            Object.freeze({
              subject: foreignSubject,
              axis: "calls" as const,
              knowledge: Object.freeze({
                precision: "exact" as const,
                relations: Object.freeze([]),
              }),
            }),
          ],
        }),
        "foreign cell",
      ],
    ];
    for (const [label, mutated, expectedText] of mutations) {
      const built = buildAuthoredImpactModel(index, mutated);
      expect(built.ok, label).toBe(false);
      if (built.ok) continue;
      expect(built.diagnostics[0], label).toMatchObject({
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      expect(built.diagnostics[0]!.message, label).toContain(expectedText);
      // And the refusal reaches the caller as a REFUSAL, not an answered report.
      const report = analyzeAuthoredImpact(index, mutated, {
        snapshot: index.snapshot,
        roots: [index.impactSeeds()[0]!.ref],
        direction: "dependencies",
        depth: "direct",
        axes: ["calls"],
      });
      expect(report.kind, label).toBe("refused");
    }
    // Control: the unmutated matrix answers.
    expect(buildAuthoredImpactModel(index, matrix).ok).toBe(true);
  });

  test("impact model refuses a cell whose gap belongs to another subject or axis", async () => {
    const { index, entry, helper } = await impactFixture();
    const base = emptyMatrix(index);
    const wrongSubject = withCells(
      base,
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "unknown" as const,
          cause: "gaps" as const,
          limitations: Object.freeze([]),
          relations: Object.freeze([]),
          gaps: Object.freeze([
            testGap(helper.ref, "calls", "population", "borrowed"),
          ]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
        }),
      }),
    );
    const built = buildAuthoredImpactModel(index, wrongSubject);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.diagnostics[0]!.message).toContain("carries a gap for");

    const wrongAxis = withCells(
      base,
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "unknown" as const,
          cause: "gaps" as const,
          limitations: Object.freeze([]),
          relations: Object.freeze([]),
          gaps: Object.freeze([
            testGap(entry.ref, "reads", "population", "borrowed"),
          ]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
        }),
      }),
    );
    const axisBuilt = buildAuthoredImpactModel(index, wrongAxis);
    expect(axisBuilt.ok).toBe(false);
    if (axisBuilt.ok) return;
    expect(axisBuilt.diagnostics[0]!.message).toContain("carries a reads gap");
  });

  test("impact keeps an exact empty distinct from an unknown cell that retains relations", async () => {
    const { index, matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function peer() { return 1; }
export function entry(obj: { f: () => number }) { return peer() + obj.f(); }
`,
      },
    ]);
    const peerCalls = cellFor(matrix, declaration("peer"), "calls").knowledge;
    expect(peerCalls).toEqual({ precision: "exact", relations: [] });
    expect(peerCalls).not.toHaveProperty("gaps");

    // The SAME axis, one subject over: unknown, and the known relation survives beside
    // the declared limitation rather than being blanked with it.
    const entryCalls = cellFor(matrix, declaration("entry"), "calls").knowledge;
    expect(entryCalls.precision).toBe("unknown");
    if (entryCalls.precision !== "unknown") return;
    expect(entryCalls.relations).toContainEqual(
      expect.objectContaining({
        certainty: "present",
        to: declaration("peer"),
        reason: "entry calls peer",
      }),
    );
    expect(entryCalls.gaps).toEqual([]);
    expect(entryCalls.limitations).toContain(PHASE_1_MEMBER_CALLEE_LIMITATION.id);
    expect(buildAuthoredImpactModel(index, matrix).ok).toBe(true);
  });

  test("impact records an unresolved callee as an unknown resolution gap, never conservative", async () => {
    // THE MIS-PORT GUARD. `conservative` is a COMPLETE SOUND SUPERSET. An unresolved
    // singleton is not a superset of anything, and the predecessor spelled it as a
    // conservative edge to a project sink — a completeness claim nothing re-checks.
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: "export function entry(cb: () => number) { return cb(); }\n",
      },
    ]);
    const calls = cellFor(matrix, declaration("entry"), "calls").knowledge;
    expect(calls.precision).toBe("unknown");
    if (calls.precision !== "unknown") return;
    expect(calls.gaps.map((gap) => gap.phase)).toEqual(["resolution"]);
    expect(calls.gaps[0]!.diagnostic).toMatchObject({
      code: "KST_IMPACT_EVIDENCE_INCOMPLETE",
      fault: "system",
    });
    // No fabricated sink edge, on any axis, anywhere in the matrix.
    for (const cell of matrix.cells) {
      expect(cell.knowledge.relations.some((relation) => relation.to.kind === "project")).toBe(
        false,
      );
    }
    // And no cell claims completeness on the strength of an unresolved name.
    expect(matrix.cells.some((cell) => cell.knowledge.precision === "conservative")).toBe(false);
  });

  test("impact records a non-exact effect tier as a conservative complete superset", async () => {
    // The one legitimate `conservative` this provider emits: the analyzer enumerated
    // every effect of the signature, so the inventory IS complete; only the membership
    // of this row is uncertain. That is a superset, and it carries no gap.
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\nexport function idle() { return 1; }\n`,
      },
    ]);
    const snapshot = indexSnapshot(project.id);
    const index = buildAuthoredIndex(project, snapshot);
    const matrix = phase1AuthoredImpactMatrix(
      index,
      project,
      new Map<string, ModuleEffects>([
        [
          "app/main.tsx",
          {
            functions: {
              idle: { name: "idle", effects: [{ kind: "reads", subject: "task", tier: "entity" }] },
            },
            callEdges: [],
            moduleState: [],
          },
        ],
      ]),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const idle = index
      .list()
      .find((row) => row.ref.kind === "module-declaration" && row.ref.name === "idle")!.ref;
    const task = index
      .list()
      .find((row) => row.ref.kind === "module-declaration" && row.ref.name === "Task")!.ref;
    const reads = cellFor(matrix, idle, "reads").knowledge;
    expect(reads.precision).toBe("conservative");
    expect(reads).not.toHaveProperty("gaps");
    expect(reads.relations).toEqual([
      { certainty: "possible", to: task, reason: "idle reads task" },
    ]);
    // Control: the same subject's `imports` inventory is an exact empty, so
    // conservative is a claim about ONE cell rather than about the subject.
    expect(cellFor(matrix, idle, "imports").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Step 1 — the three local-degradation controls                           */
  /* ---------------------------------------------------------------------- */

  test("impact leaves an ordinary function exact when a server body degrades", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function helper() { return 1; }
export async function save(value: string): Promise<string> {
  "use server";
  return value.trim();
}
export function ordinary() { return helper(); }
`,
      },
    ]);
    // The server body is what could not be analyzed.
    const saveCalls = cellFor(matrix, declaration("save"), "calls").knowledge;
    expect(saveCalls.precision).toBe("unknown");

    // And nothing else moved. An ordinary function keeps its exact call inventory...
    expect(cellFor(matrix, declaration("ordinary"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [
        { certainty: "present", to: declaration("helper"), reason: "ordinary calls helper" },
      ],
    });
    expect(cellFor(matrix, declaration("helper"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  test("impact treats accepted CSS as a declared provider limitation, not a missing TS module", async () => {
    const project = await deriveProject([
      {
        path: "src/App.tsx",
        source:
          'import "./App.css";\nexport default function App() { return <main>Hello</main>; }\n',
      },
      {
        path: "src/Helper.tsx",
        source: "export function helper() { return 1; }\n",
      },
    ]);
    const css = Object.freeze({
      path: "src/App.css",
      contentId: await projectSourceContentId(E.encode('@import "tailwindcss";\n')),
    });
    const index = buildAuthoredIndex(project, indexSnapshot(project.id), [css]);
    const matrix = phase1AuthoredImpactMatrix(
      index,
      project,
      await realEffects(project),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const cssRef = Object.freeze({ kind: "file" as const, path: css.path });
    const cssGaps = gapRows(matrix).filter(
      (gap) => authoredRefKey(gap.subject) === authoredRefKey(cssRef),
    );

    expect(cssGaps).toEqual([]);
    for (const axis of IMPACT_AXES) {
      expect(cellFor(matrix, cssRef, axis).knowledge, axis).toMatchObject({
        precision: "unknown",
        cause: "declared-limitation",
        gaps: [],
      });
    }
    const stylesheetLimitations = matrix.declaredLimitations.filter((limitation) =>
      limitation.diagnostic.message.includes("stylesheet files"),
    );
    expect(stylesheetLimitations).toHaveLength(1);
    // A limitation refuses nothing: a dry run's preview carries it beside an `allow`. Its code is a
    // notice row, so the result's diagnosticGuide holds no `stop`, which would fence the agent's
    // later mutations (Pi's bridge reads it).
    expect(stylesheetLimitations[0]!.diagnostic).toMatchObject({
      code: "KST_IMPACT_EVIDENCE_INCOMPLETE",
      fault: "system",
    });
    const preview = {
      outcome: "previewed",
      impact: { declaredLimitations: stylesheetLimitations },
    };
    expect([...diagnosticGuideCodesV1(preview, registeredDiagnosticGuide).keys()]).toEqual([
      "KST_IMPACT_EVIDENCE_INCOMPLETE",
    ]);
    expect(diagnosticGuideStopsV1(withDiagnosticGuideV1(preview, registeredDiagnosticGuide))).toBe(
      false,
    );

    const missingTsPath = "src/Helper.tsx";
    const projectMissingTs = Object.freeze({
      ...project,
      files: Object.freeze(project.files.filter((file) => file.path !== missingTsPath)),
    });
    const missingTsMatrix = phase1AuthoredImpactMatrix(
      index,
      projectMissingTs,
      await realEffects(projectMissingTs),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const missingTsRef = Object.freeze({ kind: "file" as const, path: missingTsPath });
    expect(
      gapRows(missingTsMatrix).some(
        (gap) =>
          authoredRefKey(gap.subject) === authoredRefKey(missingTsRef) &&
          gap.diagnostic.message.includes("derived project does not hold"),
      ),
    ).toBe(true);
  });

  test("impact seed coverage is total over every authored ref kind and site kind", async () => {
    // A claim nothing verifies is forbidden, at the JOIN too. Round 9 established
    // that a population join must cover every seed; round 10 happened because that lesson was applied to exactly one
    // `ref.kind`. `AuthoredRef["kind"]` and `AuthoredSiteKind` are closed unions, so
    // this table is the runtime half of the compile-time `never` — a new kind that
    // silently inherited "covered" would show up here as a missing row.
    const declarationOwner = Object.freeze({
      kind: "module-declaration" as const,
      path: "app/main.tsx",
      declarationKind: "signal" as const,
      name: "root",
    });
    const site = (siteKind: AuthoredSiteKind): AuthoredRef =>
      Object.freeze({
        kind: "site",
        owner: declarationOwner,
        siteKind,
        siteId: "root",
      });
    const rows: readonly (readonly [AuthoredRef, SeedWalkCoverage["kind"]])[] = [
      [Object.freeze({ kind: "project" }), "container"],
      [Object.freeze({ kind: "file", path: "app/main.tsx" }), "derived-file"],
      [Object.freeze({ kind: "file", path: "app/main.css" }), "stylesheet-file"],
      [declarationOwner, "walked-declaration"],
      [
        Object.freeze({
          kind: "component-declaration",
          path: "app/main.tsx",
          component: "Panel",
          declarationKind: "fn",
          name: "inner",
        }),
        "walked-declaration",
      ],
      [site("element"), "visited-site"],
      [site("binding"), "visited-site"],
    ];
    for (const [ref, expected] of rows) {
      expect(seedWalkCoverage(ref).kind, authoredRefKey(ref)).toBe(expected);
    }
    // And the population it joins against is keyed by SCOPE, so a component body
    // declaration and a module declaration of the same name are different seeds.
    expect(
      seedWalkCoverage(
        Object.freeze({
          kind: "module-declaration",
          path: "app/main.tsx",
          declarationKind: "fn",
          name: "inner",
        }),
      ),
    ).not.toEqual(seedWalkCoverage(rows[3]![0]));
  });

  test("impact analyzes a server function's body axes like an ordinary peer", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export async function save(v: string): Promise<string> { "use server"; return v; }
export function ordinary() { return 1; }
`,
      },
    ]);
    const bodyAxes = ["effects", "reads", "writes"] as const;
    for (const axis of bodyAxes) {
      expect(cellFor(matrix, declaration("save"), axis).knowledge, axis).toEqual({
        precision: "exact",
        relations: [],
      });
    }
    // THE CONTROL, and it is the half that constrains the fix. A global
    // `unavailable` — or a kind-level `requiresEffects` flip — satisfies the loop
    // above and destroys this.
    for (const axis of bodyAxes) {
      expect(cellFor(matrix, declaration("ordinary"), axis).knowledge, axis).toEqual({
        precision: "exact",
        relations: [],
      });
    }
    // Nothing produces policy relations, so a present signature still leaves `policy`
    // unresolved: the declared limitation, never exact-empty.
    for (const name of ["save", "ordinary"]) {
      expect(cellFor(matrix, declaration(name), "policy").knowledge, name).toEqual({
        precision: "unknown",
        cause: "declared-limitation",
        relations: [],
        gaps: [],
        limitations: [PHASE_1_POLICY_LIMITATION.id],
      });
    }
    // ...and `calls` is NOT one of the degraded axes: `save`'s body is `return v;`,
    // the call walk finished it with nothing unresolved, and refusing exact emptiness
    // there would claim the producer had not looked when it had.
    expect(cellFor(matrix, declaration("save"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  test("impact requires body evidence from the NF node, not from the declaration kind", async () => {
    // The inventory kind `server-operation` covers BOTH `InlineServerCallableDecl` (a real
    // `"use server"` body) and the exact native action/query leaves (wrappers), so no
    // kind-level flag can be right for both — that is why #641 forbids flipping one.
    // The node answers it, and `NormKind` is closed, so a new syntax kind must
    // declare its answer instead of inheriting "no body".
    expect(executableBodyDisposition("InlineServerCallableDecl")).toBe("executable-body");
    expect(executableBodyDisposition("FuncDecl")).toBe("executable-body");
    expect(executableBodyDisposition("ComponentDecl")).toBe("executable-body");
    expect(executableBodyDisposition("Arrow")).toBe("executable-body");
    for (const kind of [
      "CoreActionDecl",
      "RouterClientActionDecl",
      "RouterServerActionDecl",
      "RouterClientQueryDecl",
      "RouterServerQueryDecl",
    ] as const) {
      expect(executableBodyDisposition(kind)).toBe("not-a-body");
    }
    expect(executableBodyDisposition("Element")).toBe("not-a-body");

    // And it reaches the matrix: a `computed` is a container whose behaviour lives in
    // the Arrow beneath it, and the reads that arrow performs are exactly what the NF
    // walk cannot enumerate — so its `reads` cell is a frontier, while a `signal` peer
    // holding no body at all stays exact.
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createMemo, createSignal } from "solid-js";
export const [count, setCount] = createSignal(0);
export const doubled = createMemo(() => count() * 2);
`,
      },
    ]);
    const doubledReads = cellFor(matrix, declaration("doubled"), "reads").knowledge;
    expect(doubledReads.precision).toBe("unknown");
    expect(cellFor(matrix, declaration("count"), "reads").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
    // The dependency the NF walk CAN see is not merely retained — it is EXACT. The
    // walk enumerated this arrow's calls; only its reads are unknowable.
    expect(cellFor(matrix, declaration("doubled"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [
        { certainty: "present", to: declaration("count"), reason: "doubled calls count" },
      ],
    });
  });

  test("impact records a component body declaration instead of abandoning the visited row", async () => {
    // ROUND 10. `component-declaration` rows are impact seeds, are addressable roots,
    // and ARE visited by the walk — which then did `if (ref.scope === "component")
    // break;` in three arms and recorded nothing, so every one of them reported
    // `exact / []` over live calls. The owner degrading correctly does not license the
    // child seed to claim exact emptiness.
    const { index, matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createMemo, createSignal } from "solid-js";
export function peer() { return 1; }
export function inner() { return 2; }
export function Panel(props: {}) {
  const [local, setLocal] = createSignal(0);
  const inner = () => peer();
  const sibling = createMemo(() => local() * 2);
  return <span onTap={inner}>{sibling()}</span>;
}
const root = <Panel />;
`,
      },
    ]);
    const bodyRef = (name: string): AuthoredRef =>
      index
        .impactSeeds()
        .find(
          (seed) =>
            seed.ref.kind === "component-declaration" &&
            seed.ref.component === "Panel" &&
            seed.ref.name === name,
        )!.ref;

    // The seeds really are listed — if this stops holding the case is vacuous.
    expect(["local", "inner", "sibling"].map(bodyRef)).toHaveLength(3);

    // The visited row's own call is recorded against the CHILD subject.
    const innerCalls = cellFor(matrix, bodyRef("inner"), "calls").knowledge;
    expect(innerCalls.relations).toContainEqual(
      expect.objectContaining({
        certainty: "present",
        to: declaration("peer"),
        reason: "Panel.inner calls peer",
      }),
    );
    // And the inventory is EXACT: the call walk completed with nothing unresolved, so
    // `calls` is not swept along by the missing component-body signature. Asserting
    // `not.toBe("exact")` here is what froze the ride-along.
    expect(innerCalls.precision).toBe("exact");

    // A sibling call resolves inside the component's own scope: resolving
    // module-first finds nothing and opens a resolution gap over an ordinary edge.
    expect(cellFor(matrix, bodyRef("sibling"), "calls").knowledge.relations).toContainEqual(
      expect.objectContaining({
        certainty: "present",
        to: bodyRef("local"),
        reason: "Panel.sibling calls local",
      }),
    );

    // A component body declaration can never have a `ModuleEffects.functions`
    // signature, so its body axes are frontiers rather than exact empties...
    for (const axis of ["effects", "reads", "writes", "policy"] as const) {
      const cell = cellFor(matrix, bodyRef("inner"), axis).knowledge;
      expect(cell.precision, axis).toBe("unknown");
      if (cell.precision !== "unknown") continue;
      expect(cell.gaps, axis).toEqual([]);
      expect(cell.limitations, axis).toContain(
        PHASE_1_COMPONENT_DECLARATION_SIGNATURE_LIMITATION.id,
      );
    }
    // ...and the module peer of the SAME NAME does have one, so it stays exact. A
    // signature lookup keyed by bare `localName` would let `inner`'s module namesake
    // satisfy the component row's evidence requirement and re-open the false exact.
    expect(cellFor(matrix, declaration("inner"), "reads").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
    // ...and CONTROL: a body-less component declaration keeps its exact inventory,
    // so this is not a blanket over everything inside a component.
    expect(cellFor(matrix, bodyRef("local"), "reads").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
    // ...and the analyzable module peer is untouched, which is the whole point of a
    // subject-scoped matrix.
    expect(cellFor(matrix, declaration("peer"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  test("impact splits body evidence by axis: calls answers to the walk, not the signature", async () => {
    // BOTH DIRECTIONS OF THE SAME HONESTY RULE, in one fixture.
    //
    // A false empty lies by claiming the producer looked when it did not. Sweeping
    // `calls` into the missing-signature degradation lies the other way — it claims
    // the producer did NOT look when observation completed with a complete inventory
    // — and for a createMemo binding, `InlineServerCallableDecl` and every
    // component-body name, which `ModuleEffects` never keys at all, that lie is
    // PERMANENT. Both are dishonest reports.
    //
    // The distinguishing question is "did the call walk complete for this subject
    // with nothing unresolved?", never "does a signature exist?".
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createEffect, createMemo, createSignal } from "solid-js";
export const [count, setCount] = createSignal(0);
export function peer() { return 1; }
export const doubled = createMemo(() => count() * 2);
export const watcher = createEffect(() => { setCount(1); });
export async function save(v: string): Promise<string> { "use server"; return v; }
export function blind(obj: { f: () => number }) { return obj.f(); }
const root = <button onTap={peer} />;
`,
      },
    ]);
    const callsOf = (name: string) => cellFor(matrix, declaration(name), "calls").knowledge;

    // (a) RIDE-ALONG — complete walk, one resolved call, no signature that can ever
    //     exist for a createMemo binding. Exact.
    expect(callsOf("doubled")).toEqual({
      precision: "exact",
      relations: [
        { certainty: "present", to: declaration("count"), reason: "doubled calls count" },
      ],
    });

    // (b) COMPLETE AND EMPTY — a server body with no call at all. A checked exact
    //     empty, not a refusal borrowed from the effects axis.
    expect(callsOf("save")).toEqual({ precision: "exact", relations: [] });

    // (c) THE WALK ITSELF WAS INCOMPLETE — the imported Solid setter is not an
    //     authored declaration, so the impact graph records one resolution gap.
    const watcherCalls = callsOf("watcher");
    expect(watcherCalls.precision).toBe("unknown");
    if (watcherCalls.precision !== "unknown") return;
    expect(watcherCalls.gaps).toHaveLength(1);
    expect(watcherCalls.gaps[0]?.diagnostic.message).toContain("watcher calls setCount");
    expect(watcherCalls.limitations).not.toContain(
      PHASE_1_SERVER_OPERATION_SIGNATURE_LIMITATION.id,
    );
    // Same shape on a subject that DOES have a signature, so the degradation is the
    // walk's doing in both cases.
    expect(callsOf("blind").precision).toBe("unknown");

    // ...and a component subject, whose body this producer runs no call walk over.
    const { matrix: componentMatrix, declaration: componentDeclaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function peerB() { return 1; }
export function Card(props: {}) {
  function local() { return peerB(); }
  return <button onTap={local}>Card</button>;
}
const cardRoot = <Card />;
`,
      },
    ]);
    expect(
      cellFor(componentMatrix, componentDeclaration("Card"), "calls").knowledge.precision,
    ).toBe("unknown");

    // Ordinary createMemo and createEffect bindings are VarDecl/Call rows, so
    // ModuleEffects still omit their signatures.
    for (const name of ["doubled", "watcher"] as const) {
      for (const axis of ["reads", "writes", "effects", "policy"] as const) {
        expect(
          cellFor(matrix, declaration(name), axis).knowledge.precision,
          `${name}.${axis}`,
        ).toBe("unknown");
      }
    }
    for (const axis of ["reads", "writes", "effects"] as const) {
      expect(cellFor(matrix, declaration("save"), axis).knowledge, `save.${axis}`).toEqual({
        precision: "exact",
        relations: [],
      });
    }
    // CONTROL: a plain function whose signature IS present stays exact on every body
    // axis but `policy`, which nothing produces.
    for (const axis of ["calls", "reads", "writes", "effects"] as const) {
      expect(cellFor(matrix, declaration("peer"), axis).knowledge, axis).toEqual({
        precision: "exact",
        relations: [],
      });
    }
  });

  test("impact splits body evidence by axis when a file has no effect facts at all", async () => {
    // The SECOND signature-absence site: `effectsByPath` missing the file entirely,
    // rather than holding an entry without the key. It is the same silence about the
    // same four axes, and it must make the same split — a guard applied at one of two
    // identical sites is the shape that produced this defect class in the first place.
    // Nothing else in the suite reaches this branch, so without this case the split
    // here is unproven.
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `export function peer() { return 1; }
export function entry() { return peer(); }
export function blind(obj: { f: () => number }) { return obj.f(); }
`,
      },
    ]);
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const matrix = phase1AuthoredImpactMatrix(
      index,
      project,
      new Map<string, ModuleEffects>(),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const declaration = (name: string): AuthoredRef =>
      index.list().find((row) => row.ref.kind === "module-declaration" && row.ref.name === name)!
        .ref;

    // The call walk ran and completed for both bodies, so `calls` is exact even
    // though this file has no effect facts whatsoever.
    expect(cellFor(matrix, declaration("entry"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [{ certainty: "present", to: declaration("peer"), reason: "entry calls peer" }],
    });
    expect(cellFor(matrix, declaration("peer"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
    // ...and the walk's own residue still degrades `calls`, with no effect facts
    // anywhere to be confused for the cause.
    expect(cellFor(matrix, declaration("blind"), "calls").knowledge.precision).toBe("unknown");
    // The four axes the missing facts actually silence.
    for (const name of ["entry", "peer", "blind"] as const) {
      for (const axis of ["reads", "writes", "effects", "policy"] as const) {
        expect(
          cellFor(matrix, declaration(name), axis).knowledge.precision,
          `${name}.${axis}`,
        ).toBe("unknown");
      }
    }
  });

  test("impact degrades every body axis for an effect signature it cannot attribute", async () => {
    // Distinct from a MISSING signature, and the distinction is why `calls` stays in
    // this arm's degraded set: the facts are PRESENT — call edges included — and the
    // producer could not place them on any subject. Evidence seen and not attributed
    // is a real observation loss on every axis it carried, including calls.
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: "export function peer() { return 1; }\n",
      },
    ]);
    const index = buildAuthoredIndex(project, indexSnapshot(project.id));
    const matrix = phase1AuthoredImpactMatrix(
      index,
      project,
      new Map<string, ModuleEffects>([
        [
          "app/main.tsx",
          {
            functions: {
              peer: { name: "peer", effects: [] },
              ghost: { name: "ghost", effects: [] },
            },
            callEdges: [],
            moduleState: [],
          },
        ],
      ]),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const file = index
      .list()
      .find((row) => row.ref.kind === "file" && row.ref.path === "app/main.tsx")!.ref;
    for (const axis of ["calls", "reads", "writes", "effects", "policy"] as const) {
      const cell = cellFor(matrix, file, axis).knowledge;
      expect(cell.precision, axis).toBe("unknown");
      if (cell.precision !== "unknown") continue;
      expect(
        cell.gaps.some(
          (gap) =>
            gap.phase === "resolution" &&
            gap.diagnostic.message.includes("effect signature app/main.tsx#ghost"),
        ),
        axis,
      ).toBe(true);
    }
    // CONTROL: the signature that DID attribute leaves its subject exact.
    const peer = index
      .list()
      .find((row) => row.ref.kind === "module-declaration" && row.ref.name === "peer")!.ref;
    for (const axis of ["calls", "reads", "writes", "effects"] as const) {
      expect(cellFor(matrix, peer, axis).knowledge, axis).toEqual({
        precision: "exact",
        relations: [],
      });
    }
  });

  test("impact applies the member-callee limitation only to the source subject", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function peer() { return 1; }
export function entry(obj: { f: () => number }) { return obj.f(); }
`,
      },
    ]);
    const limited = matrix.cells.filter(
      (cell) =>
        cell.axis === "calls" &&
        cell.knowledge.precision === "unknown" &&
        cell.knowledge.limitations.includes(PHASE_1_MEMBER_CALLEE_LIMITATION.id),
    );
    expect(limited.length).toBeGreaterThan(0);
    expect(new Set(limited.map((cell) => authoredRefKey(cell.subject)))).toEqual(
      new Set([authoredRefKey(declaration("entry"))]),
    );
    expect(cellFor(matrix, declaration("peer"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  test("impact producer gap domains cover a cross-file target and exclude the project ref", async () => {
    // `mayTarget` SOUNDNESS. Reverse closure is "known incoming plus every source gap
    // whose domain contains the target", so a domain that is too NARROW loses reverse
    // paths silently. This provider cannot bound an unseen construct to its own file:
    // `resolveModuleTarget` falls back to `project.exports` for a bare name the file
    // never imported, and a callback value can carry any authored function. Narrowing
    // this domain to the source file makes this case fail.
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: "export function entry(cb: () => number) { return cb(); }\n",
      },
      { path: "app/other.tsx", source: "export function peer() { return 2; }\n" },
    ]);
    const gap = gapRows(matrix, "calls").find(
      (row) => authoredRefKey(row.subject) === authoredRefKey(declaration("entry")),
    )!;
    expect(gap).toBeDefined();
    expect(impactMayTargetContains(matrix.mayTarget, declaration("peer"))).toBe(true);
    // The one narrowing this provider CAN justify: every relation it records targets a
    // declaration, so the project ref and file refs are outside every domain.
    expect(impactMayTargetContains(matrix.mayTarget, { kind: "project" })).toBe(false);
    expect(impactMayTargetContains(matrix.mayTarget, { kind: "file", path: "app/other.tsx" })).toBe(
      false,
    );
  });

  /* ---------------------------------------------------------------------- */
  /* Step 3 — directed closure                                               */
  /* ---------------------------------------------------------------------- */

  test("impact walks dependencies and dependents transitively with deterministic distance", async () => {
    const { snapshot, index, entry, helper, tail } = await impactFixture();
    const matrix = withCells(
      emptyMatrix(index),
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
        }),
      }),
      Object.freeze({
        subject: helper.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(tail.ref, "helper calls tail")]),
        }),
      }),
    );

    const dependencies = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [entry.ref],
        direction: "dependencies",
        depth: "transitive",
        axes: ["calls"],
      }),
    );
    expect(
      dependencies.edges.map((edge) => [
        (edge.from as { name: string }).name,
        (edge.to as { name: string }).name,
        edge.distance,
        edge.direction,
        edge.path,
      ]),
    ).toEqual([
      ["entry", "helper", 1, "dependency", "certain"],
      ["helper", "tail", 2, "dependency", "certain"],
    ]);

    const dependents = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [tail.ref],
        direction: "dependents",
        depth: "transitive",
        axes: ["calls"],
      }),
    );
    expect(dependents.edges.map((edge) => edge.distance)).toEqual([1, 2]);
    expect(dependents.edges.map((edge) => authoredRefKey(edge.from))).toEqual([
      authoredRefKey(helper.ref),
      authoredRefKey(entry.ref),
    ]);
    // Canonical relation direction survives reversal: `from` is always the dependent.
    expect(dependents.edges.every((edge) => edge.direction === "dependent")).toBe(true);
    // Deterministic: the same request twice is the same array.
    expect(
      answered(
        analyzeAuthoredImpact(index, matrix, {
          snapshot,
          roots: [tail.ref],
          direction: "dependents",
          depth: "transitive",
          axes: ["calls"],
        }),
      ).edges,
    ).toEqual(dependents.edges);
  });

  test("impact direction both is two independent closures and cannot zig-zag", async () => {
    const { snapshot, index, entry, helper, tail } = await impactFixture();
    // entry -> helper and tail -> helper. An alternating walk from `entry` would go
    // forward to `helper` and then BACKWARD to `tail`; two independent closures cannot.
    const matrix = withCells(
      emptyMatrix(index),
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
        }),
      }),
      Object.freeze({
        subject: tail.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(helper.ref, "tail calls helper")]),
        }),
      }),
    );
    const both = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [entry.ref],
        direction: "both",
        depth: "transitive",
        axes: ["calls"],
      }),
    );
    const touched = new Set(
      both.edges.flatMap((edge) => [authoredRefKey(edge.from), authoredRefKey(edge.to)]),
    );
    expect(touched.has(authoredRefKey(tail.ref))).toBe(false);
    expect(both.edges).toHaveLength(1);
    // Control: rooted at `helper`, the dependent closure DOES find `tail`, so the
    // absence above is the walk's shape and not a missing relation.
    const reverse = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [helper.ref],
        direction: "both",
        depth: "transitive",
        axes: ["calls"],
      }),
    );
    expect(reverse.edges.map((edge) => authoredRefKey(edge.from)).sort()).toEqual(
      [authoredRefKey(entry.ref), authoredRefKey(tail.ref)].sort(),
    );
  });

  test("impact reverse closure projects a gap only when its mayTarget contains the root", async () => {
    const { snapshot, index, entry, helper, tail } = await impactFixture();
    const reachable = testGap(tail.ref, "calls", "population", "tail body unanalyzed");
    const excluded = testGap(tail.ref, "calls", "population", "tail body unanalyzed elsewhere");
    const matrixWith = (gap: ImpactGapV1, mayTarget: ImpactMayTargetDomainV1) =>
      withCells(
        Object.freeze({ ...emptyMatrix(index), mayTarget }),
        Object.freeze({
          subject: tail.ref,
          axis: "calls" as const,
          knowledge: Object.freeze({
            precision: "unknown" as const,
            cause: "gaps" as const,
            limitations: Object.freeze([]),
            relations: Object.freeze([]),
            gaps: Object.freeze([gap]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
          }),
        }),
      );
    const query = (gap: ImpactGapV1, mayTarget: ImpactMayTargetDomainV1) =>
      answered(
        analyzeAuthoredImpact(index, matrixWith(gap, mayTarget), {
          snapshot,
          roots: [helper.ref],
          direction: "dependents",
          depth: "direct",
          axes: ["calls"],
        }),
      );

    const degraded = query(reachable, { kind: "refs", refs: [helper.ref] });
    expect(degraded.edges).toEqual([
      expect.objectContaining({
        direction: "dependent",
        from: tail.ref,
        to: helper.ref,
        evidence: "possible",
        path: "possible",
        gap: reachable.id,
      }),
    ]);
    expect(degraded.relevantGaps.map((gap) => gap.id)).toEqual([reachable.id]);

    // The same gap on the same subject with a domain that EXCLUDES the queried target
    // degrades nothing — the frontier cannot reach the answer.
    const untouched = query(excluded, { kind: "refs", refs: [entry.ref] });
    expect(untouched.edges).toEqual([]);
    expect(untouched.relevantGaps).toEqual([]);
    // ...but the complete ledger still carries it: pagination and relevance narrow the
    // view, never the evidence.
    expect(untouched.gaps.map((gap) => gap.id)).toEqual([excluded.id]);
  });

  test("impact path status degrades through a possible hop and stays certain otherwise", async () => {
    const { snapshot, index, entry, helper, tail } = await impactFixture();
    const matrix = withCells(
      emptyMatrix(index),
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "conservative" as const,
          relations: Object.freeze([possibleRelation(helper.ref, "entry may call helper")]),
        }),
      }),
      Object.freeze({
        subject: helper.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(tail.ref, "helper calls tail")]),
        }),
      }),
    );
    const report = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [entry.ref],
        direction: "dependencies",
        depth: "transitive",
        axes: ["calls"],
      }),
    );
    expect(report.edges.map((edge) => [edge.distance, edge.evidence, edge.path])).toEqual([
      [1, "possible", "possible"],
      // The second hop's own evidence is PRESENT; the PATH that reached it is not.
      [2, "present", "possible"],
    ]);
    const summary = report.summaries.find((row) => row.axis === "calls")!;
    expect(summary.certain).toEqual({ direct: 0, transitive: 0 });
    expect(summary.possible).toEqual({ direct: 1, transitive: 1 });
  });

  test("impact display summaries expose counts and no axis verdict", async () => {
    const { snapshot, index, entry, helper } = await impactFixture();
    const matrix = withCells(
      emptyMatrix(index),
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "unknown" as const,
          cause: "gaps" as const,
          limitations: Object.freeze([]),
          relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
          gaps: Object.freeze([
            testGap(entry.ref, "calls", "observation", "body unanalyzed"),
          ]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
        }),
      }),
    );
    const report = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [entry.ref],
        direction: "dependencies",
        depth: "direct",
        axes: ["calls"],
      }),
    );
    const summary = report.summaries.find((row) => row.axis === "calls")!;
    // A summary is a DISPLAY value. It carries no member a consumer could mistake for
    // a verdict, so "read the cell" is enforced by the type rather than by a comment.
    expect(Object.keys(summary).sort()).toEqual([
      "axis",
      "certain",
      "display",
      "possible",
      "subjects",
    ]);
    expect(summary.subjects.unknown).toBe(1);
    expect(summary.subjects.exact).toBe(index.impactSeeds().length - 1);
    // oxlint-disable-next-line eslint/no-constant-condition -- type-only check that never runs
    if (false) {
      // @ts-expect-error a display summary has no precision verdict
      const precision: string = summary.precision;
      // @ts-expect-error a display summary has no evaluated flag
      const evaluated: boolean = summary.evaluated;
      void precision;
      void evaluated;
    }
    // The authoritative answer lives in the cell, and it is still there.
    expect(
      report.coverage.find(
        (cell) =>
          authoredRefKey(cell.subject) === authoredRefKey(entry.ref) && cell.axis === "calls",
      )!.knowledge.precision,
    ).toBe("unknown");
  });

  /* ---------------------------------------------------------------------- */
  /* Requests, pagination, refusals                                          */
  /* ---------------------------------------------------------------------- */

  test("impact refuses a malformed request distinctly instead of as an unknown report", async () => {
    const { snapshot, index, entry } = await impactFixture();
    const matrix = emptyMatrix(index);
    const refused = analyzeAuthoredImpact(index, matrix, {
      snapshot: { ...snapshot, head: { ...snapshot.head, seq: snapshot.head.seq + 1 } },
      roots: [entry.ref],
      direction: "dependencies",
      depth: "direct",
      axes: ["calls"],
    });
    expect(refused.kind).toBe("refused");
    if (refused.kind !== "refused") return;
    expect(refused.diagnostics[0]).toMatchObject({
      code: "KST_PROJECT_CHANGE_INVALID",
      fault: "user",
    });
    // oxlint-disable-next-line eslint/no-constant-condition -- type-only check that never runs
    if (false) {
      // @ts-expect-error a refusal answered nothing and carries no coverage
      const coverage = refused.coverage;
      void coverage;
    }
    // Control: the same matrix answers a well-formed request.
    expect(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [entry.ref],
        direction: "dependencies",
        depth: "direct",
        axes: ["calls"],
      }).kind,
    ).toBe("report");
  });

  /* ---------------------------------------------------------------------- */
  /* Step 4 — knowledge-aware comparison                                     */
  /* ---------------------------------------------------------------------- */

  test("impact delta mints added or removed only when the opposite side proves absence", async () => {
    const { snapshot, index, entry, helper } = await impactFixture();
    const request = {
      snapshot,
      roots: [entry.ref],
      direction: "both" as const,
      depth: "transitive" as const,
      axes: ["calls"] as const,
    };
    const analyze = (matrix: AuthoredImpactMatrixV1) =>
      answered(analyzeAuthoredImpact(index, matrix, request));
    const empty = emptyMatrix(index);
    const withPresent = withCells(
      empty,
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "exact" as const,
          relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
        }),
      }),
    );
    const withPossible = withCells(
      empty,
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "conservative" as const,
          relations: Object.freeze([possibleRelation(helper.ref, "entry may call helper")]),
        }),
      }),
    );
    const gap = testGap(entry.ref, "calls", "observation", "entry body unanalyzed");
    const unknownSide = withCells(
      empty,
      Object.freeze({
        subject: entry.ref,
        axis: "calls" as const,
        knowledge: Object.freeze({
          precision: "unknown" as const,
          cause: "gaps" as const,
          limitations: Object.freeze([]),
          relations: Object.freeze([]),
          gaps: Object.freeze([gap]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
        }),
      }),
    );

    // An exact empty proves absence, so a present relation beside it is definitely new.
    const added = authoredImpactDelta(analyze(empty), analyze(withPresent));
    expect(added.rows).toEqual([
      expect.objectContaining({
        status: "added",
        certainty: "present",
        from: entry.ref,
        to: helper.ref,
        blockingGaps: [],
      }),
    ]);
    expect(added.modelTag).toBe(IMPACT_MODEL_TAG);
    expect(expandImpactCoverage(added.before).length).toBeGreaterThan(0);
    expect(expandImpactCoverage(added.after).length).toBeGreaterThan(0);

    const removed = authoredImpactDelta(analyze(withPresent), analyze(empty));
    expect(removed.rows).toEqual([expect.objectContaining({ status: "removed" })]);

    // An UNKNOWN opposite proves nothing, so the same appearance is only possible...
    const possiblyAdded = authoredImpactDelta(analyze(unknownSide), analyze(withPresent));
    expect(possiblyAdded.rows).toEqual([
      expect.objectContaining({
        status: "possibly-added",
        certainty: "present",
        blockingGaps: [gap.id],
      }),
    ]);
    const possiblyRemoved = authoredImpactDelta(analyze(withPresent), analyze(unknownSide));
    expect(possiblyRemoved.rows).toEqual([
      expect.objectContaining({
        status: "possibly-removed",
        blockingGaps: [gap.id],
      }),
    ]);

    // ...and a merely POSSIBLE relation beside an unknown opposite establishes neither
    // its existence nor its novelty.
    const indeterminate = authoredImpactDelta(analyze(unknownSide), analyze(withPossible));
    expect(indeterminate.rows).toEqual([
      expect.objectContaining({
        status: "indeterminate",
        certainty: "possible",
        blockingGaps: [gap.id],
      }),
    ]);

    // A complete conservative superset that omits the relation DOES prove absence.
    const supersetProves = authoredImpactDelta(analyze(withPossible), analyze(withPresent));
    expect(supersetProves.rows).toEqual([]);

    // Unchanged on both sides is not a row at all.
    expect(authoredImpactDelta(analyze(withPresent), analyze(withPresent)).rows).toEqual([]);
  });

  test("impact delta relevance excludes a gap that cannot reach the consulted closure", async () => {
    const { snapshot, index, entry, helper, tail } = await impactFixture();
    const reachable = testGap(tail.ref, "calls", "population", "reaches helper");
    const unreachable = testGap(tail.ref, "calls", "population", "reaches only itself");
    const build = (gap: ImpactGapV1, mayTarget: ImpactMayTargetDomainV1) =>
      withCells(
        Object.freeze({ ...emptyMatrix(index), mayTarget }),
        Object.freeze({
          subject: entry.ref,
          axis: "calls" as const,
          knowledge: Object.freeze({
            precision: "exact" as const,
            relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
          }),
        }),
        Object.freeze({
          subject: tail.ref,
          axis: "calls" as const,
          knowledge: Object.freeze({
            precision: "unknown" as const,
            cause: "gaps" as const,
            limitations: Object.freeze([]),
            relations: Object.freeze([]),
            gaps: Object.freeze([gap]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
          }),
        }),
      );
    const report = (gap: ImpactGapV1, mayTarget: ImpactMayTargetDomainV1) =>
      answered(
        analyzeAuthoredImpact(index, build(gap, mayTarget), {
          snapshot,
          roots: [entry.ref],
          direction: "both",
          depth: "transitive",
          axes: ["calls"],
        }),
      );

    const near = report(reachable, { kind: "refs", refs: [helper.ref] });
    expect(near.gaps.map((row) => row.id)).toEqual([reachable.id]);
    expect(near.relevantGaps.map((row) => row.id)).toEqual([reachable.id]);

    const far = report(unreachable, { kind: "refs", refs: [tail.ref] });
    // The COMPLETE ledger still carries it — evidence is never narrowed...
    expect(far.gaps.map((row) => row.id)).toEqual([unreachable.id]);
    // ...but nothing about this change is blocked by it.
    expect(far.relevantGaps).toEqual([]);
    expect(authoredImpactDelta(far, far).relevantGaps).toEqual([]);
    expect(authoredImpactDelta(near, near).relevantGaps).toEqual([reachable.id]);
  });

  test("served impact delta resolves every gap a row cites, relevant or not", async () => {
    const { snapshot, index, entry, helper } = await impactFixture();
    const gap = testGap(entry.ref, "calls", "observation", "entry body unanalyzed");
    // A domain without `project`, so a request rooted at `project` consults nothing the
    // gap could reach: the gap is not relevant, yet the row below cites it.
    const base = Object.freeze({
      ...emptyMatrix(index),
      mayTarget: { kind: "refs" as const, refs: [helper.ref] },
    });
    const analyze = (matrix: AuthoredImpactMatrixV1) =>
      answered(
        analyzeAuthoredImpact(index, matrix, {
          snapshot,
          roots: [{ kind: "project" }],
          direction: "both",
          depth: "transitive",
          axes: ["calls"],
        }),
      );
    const before = analyze(
      withCells(
        base,
        Object.freeze({
          subject: entry.ref,
          axis: "calls" as const,
          knowledge: Object.freeze({
            precision: "exact" as const,
            relations: Object.freeze([presentRelation(helper.ref, "entry calls helper")]),
          }),
        }),
      ),
    );
    const after = analyze(
      withCells(
        base,
        Object.freeze({
          subject: entry.ref,
          axis: "calls" as const,
          knowledge: Object.freeze({
            precision: "unknown" as const,
            cause: "gaps" as const,
            limitations: Object.freeze([]),
            relations: Object.freeze([]),
            gaps: Object.freeze([gap]) as unknown as readonly [ImpactGapV1, ...ImpactGapV1[]],
          }),
        }),
      ),
    );
    const delta = authoredImpactDelta(before, after);
    expect(delta.relevantGaps).toEqual([]);
    expect(delta.rows).toEqual([
      expect.objectContaining({ status: "possibly-removed", blockingGaps: [gap.id] }),
    ]);
    const served = serveImpactDelta(delta);
    expect(served.relevantGaps).toEqual([
      expect.objectContaining({
        id: gap.id,
        subject: entry.ref,
        axis: "calls",
        phase: "observation",
      }),
    ]);
  });

  test("impact evidence cost on a realistic project stays proportional to seeds by axes", async () => {
    // The model evidence is part of a HASHED identity: preparation binds the
    // full unpaginated value into `previewId` and commit re-derives it on every
    // commit. The shape of that cost is measured here rather than discovered later.
    const { project, snapshot, index, matrix } = await producerFixture([
      { path: "app/main.tsx", source: EXHAUSTIVE_INDEX_SOURCE },
      { path: "app/helper.tsx", source: "export function helper() { return 1; }\n" },
    ]);
    void project;
    const seeds = index.impactSeeds().length;
    expect(matrix.cells).toHaveLength(seeds * IMPACT_AXES.length);
    const report = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: index.impactSeeds().map((seed) => seed.ref),
        direction: "both",
        depth: "transitive",
        axes: IMPACT_AXES,
      }),
    );
    const delta = authoredImpactDelta(report, report);
    const bytes = JSON.stringify(delta).length;
    // RE-MEASURED 2026-08-07 (round-10 fix, then its axis split) on this fixture:
    // 33 seeds x 10 axes = 330 cells, 162 gaps, 3778 edges; report 2.40 MB, delta
    // 521 KB (~1579 bytes per cell across both sides).
    //
    // The reading moved twice, and both moves are the same lesson. Closing the false
    // empties took it from 39 gaps / 929 edges / 221 KB to 178 / 4146 / 559 KB —
    // component-body seeds, site seeds and unanalyzed server bodies had been claiming
    // exact emptiness for free. Splitting body evidence by axis then took back
    // 16 gaps and 368 edges: `calls` had been riding the missing-signature
    // degradation even after its walk completed, so the ledger was paying for a
    // claim that was not true either. A gap costs far more than a cell — each one
    // projects reverse-closure edges across the project-wide `mayTarget` domain — so
    // the edge count moves super-linearly in the gap count and an unnecessary
    // degradation is expensive as well as dishonest.
    //
    // HEADROOM: the delta sits at 74% of the byte bound and 79% of the per-cell
    // bound. The next degradation source added to this producer should expect to
    // trip these bounds, and raising them is a decision, not a formality.
    // One cell per seed per axis on BOTH sides and nothing that grows with the edge
    // count: the delta binds coverage and relation rows, never the closure.
    expect(expandImpactCoverage(delta.before)).toHaveLength(seeds * IMPACT_AXES.length);
    expect(expandImpactCoverage(delta.after)).toHaveLength(seeds * IMPACT_AXES.length);
    // …and the SERVED evidence is a fraction of it, which is the point of the elision:
    // an all-exact project pays for its population once, not once per cell.
    expect(delta.before.coverage.length).toBeLessThan(seeds * IMPACT_AXES.length);
    expect(delta.rows).toEqual([]);
    expect(report.edges.length).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(700_000);
    expect(bytes / (seeds * IMPACT_AXES.length)).toBeLessThan(2_000);
    // The gap ledger is bound ONCE, inside the cells that own it.
    expect(JSON.stringify(delta.before).includes('"gaps"')).toBe(true);
    expect(impactSideGaps(delta.before).length).toBe(
      delta.before.coverage
        .filter((cell) => cell.knowledge.precision === "unknown")
        .reduce(
          (total, cell) =>
            total + (cell.knowledge.precision === "unknown" ? cell.knowledge.gaps.length : 0),
          0,
        ),
    );
  });

  /* ---------------------------------------------------------------------- */
  /* Session and the impact provider end to end                              */
  /* ---------------------------------------------------------------------- */

  test("impact producer keeps a nested-declaration subtree and its calls apart", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function peer() { return 1; }
export function entry() {
  function nested() { return peer(); }
  return nested();
}
`,
      },
    ]);
    const calls = cellFor(matrix, declaration("entry"), "calls").knowledge;
    expect(calls.precision).toBe("unknown");
    if (calls.precision !== "unknown") return;
    const messages = calls.gaps.map((gap) => gap.diagnostic.message);
    expect(messages.some((message) => message.includes("entry calls nested"))).toBe(true);
    expect(
      messages.some((message) =>
        message.includes("entry contains calls in skipped FuncDecl subtree"),
      ),
    ).toBe(true);
    expect(calls.gaps.every((gap) => gap.phase === "resolution")).toBe(true);
    expect(cellFor(matrix, declaration("peer"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });

  test("impact producer marks component body gaps unknown while preserving canonical source bindings", async () => {
    const { snapshot, index, matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `export function peerA() { return 1; }
export function Card(props: {}) {
  function local() { return peerA(); }
  return <button id="card/button" onTap={local}>Card</button>;
}
const root = <Card />;
`,
      },
    ]);
    const cardCalls = cellFor(matrix, declaration("Card"), "calls").knowledge;
    expect(cardCalls.precision).toBe("unknown");
    if (cardCalls.precision !== "unknown") return;
    // A DECLARED LIMITATION, not a gap: `ModuleEffects` never analyzes a component body,
    // so this says nothing about this change and must not gate it. The cell is still
    // `unknown`, and the reason is still reachable — through the declaration.
    expect(cardCalls.cause).toBe("declared-limitation");
    expect(cardCalls.gaps).toEqual([]);
    expect(cardCalls.limitations).toEqual([PHASE_1_COMPONENT_BODY_LIMITATION.id]);
    expect(matrix.declaredLimitations.map((row) => row.id)).toContain(
      PHASE_1_COMPONENT_BODY_LIMITATION.id,
    );
    expect(PHASE_1_COMPONENT_BODY_LIMITATION.phase).toBe("population");
    const cardRefs = cellFor(matrix, declaration("Card"), "references").knowledge;
    // THE REFERENCES PROJECTION. A component's body degradation projects into the
    // `references` axis too. When the body cells carried gaps this fell out of the gap
    // projection for free; a limitation has to be projected explicitly, and forgetting
    // it turned this cell into `exact / []` — a FALSE EMPTY, reported as "analyzed and
    // genuinely nothing here" about a body nothing analyzed. The shape validator cannot
    // catch that: an exact cell with no gaps is structurally perfect.
    expect(cardRefs.precision).toBe("unknown");
    if (cardRefs.precision !== "unknown") return;
    expect(cardRefs.limitations).toContain(PHASE_1_COMPONENT_BODY_LIMITATION.id);
    // The peer whose body IS analyzable is untouched by the component's gap.
    expect(cellFor(matrix, declaration("peerA"), "calls").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });

    const bindingSite = index
      .list()
      .find((row) => row.ref.kind === "site" && row.ref.siteKind === "binding");
    expect(bindingSite).toMatchObject({
      family: "bind",
      ref: {
        kind: "site",
        owner: declaration("Card"),
        siteKind: "binding",
        siteId: JSON.stringify(["s5", "onTap"]),
      },
    });
    expect(bindingSite).toBeDefined();
    const local = index
      .impactSeeds()
      .find(
        (seed) =>
          seed.ref.kind === "component-declaration" &&
          seed.ref.component === "Card" &&
          seed.ref.name === "local",
      );
    expect(local).toBeDefined();
    expect(cellFor(matrix, bindingSite!.ref, "bindings").knowledge).toEqual({
      precision: "exact",
      relations: [
        {
          certainty: "present",
          to: local!.ref,
          reason: "s5.onTap binds local",
        },
      ],
    });
    const bindingReport = answered(
      analyzeAuthoredImpact(index, matrix, {
        snapshot,
        roots: [bindingSite!.ref],
        direction: "dependencies",
        depth: "direct",
        axes: ["bindings"],
      }),
    );
    expect(bindingReport.edges[0]).toMatchObject({
      from: bindingSite!.ref,
      to: local!.ref,
      evidence: "present",
      path: "certain",
    });
    expect(
      index.list().some((row) => row.ref.kind === "site" && row.ref.siteKind === "element"),
    ).toBe(true);
  });

  test("impact declarative guard walks a call-bearing element attribute", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function helper() { return 1; }
export const [count, setCount] = createSignal(0);
export function panel() { return <span data={{ n: helper() }}>x</span>; }
export function root() { return <span label={count()} />; }
`,
      },
    ]);
    expect(relationRows(matrix, "calls")).toContainEqual({
      from: declaration("panel"),
      to: declaration("helper"),
      reason: "panel calls helper",
      certainty: "present",
    });
    expect(relationRows(matrix, "calls")).toContainEqual({
      from: declaration("root"),
      to: declaration("count"),
      reason: "root calls count",
      certainty: "present",
    });
    expect(cellFor(matrix, declaration("panel"), "calls").knowledge.precision).toBe("exact");
  });

  test("impact field walk reaches computed keys and bare attribute values", async () => {
    const { matrix } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function helper() { return 1; }
export function other() { return 2; }
export const key = "k";
export const [computed] = createSignal(<span data={{ [key]: helper }}>x</span>);
export const [panel] = createSignal(<span label={helper}>x</span>);
export const [root] = createSignal(<span data={{ n: true ? helper : other }} />);
`,
      },
    ]);
    const reasons = relationRows(matrix, "calls").map((row) => row.reason);
    // A peer under a COMPUTED key: the walk fired only on `Prop`, so this whole
    // position was invisible.
    expect(reasons).toContain("computed references helper");
    // A bare Ident in a non-event ATTRIBUTE: the field walk needed a `Prop`, the call
    // walk needed a `Call`, and `bindings` only matches `on*`.
    expect(reasons).toContain("panel references helper");
    expect(reasons).toContain("root references helper");
    expect(reasons).toContain("root references other");
  });

  test("impact field walk skips local values with an authored-peer control", async () => {
    const { matrix, declaration } = await producerFixture([
      {
        path: "app/main.tsx",
        source: `import { createSignal } from "solid-js";
export function helper() { return 1; }
const label = "hello";
const n = 3;
export const [panel] = createSignal(<span data={{ label, n, h: helper }}>x</span>);
`,
      },
    ]);
    expect(relationRows(matrix, "calls")).toContainEqual({
      from: declaration("panel"),
      to: declaration("helper"),
      reason: "panel references helper",
      certainty: "present",
    });
    // `label` and `n` are plain local values, not authored objects. Recording them
    // would open a resolution gap on a shape as ordinary as an object attribute, which
    // is false rather than merely imprecise.
    for (const reason of ["panel references label", "panel references n"]) {
      expect(relationRows(matrix, "calls")).not.toContainEqual(expect.objectContaining({ reason }));
    }
    expect(cellFor(matrix, declaration("panel"), "calls").knowledge.precision).toBe("exact");
  });

  test("impact producer degrades only the callable its effect facts omit", async () => {
    const project = await deriveProject([
      {
        path: "app/main.tsx",
        source: `export function seen() { return 1; }\nexport function unseen() { return 2; }\n`,
      },
    ]);
    const snapshot = indexSnapshot(project.id);
    const index = buildAuthoredIndex(project, snapshot);
    void snapshot;
    const matrix = phase1AuthoredImpactMatrix(
      index,
      project,
      new Map<string, ModuleEffects>([
        [
          "app/main.tsx",
          {
            functions: { seen: { name: "seen", effects: [] } },
            callEdges: [],
            moduleState: [],
          },
        ],
      ]),
      EXPLICITLY_EMPTY_METHOD_CATALOG,
    );
    const declaration = (name: string): AuthoredRef =>
      index.list().find((row) => row.ref.kind === "module-declaration" && row.ref.name === name)!
        .ref;
    // The SIGNATURE-fed axes: only the callable the facts omit degrades.
    // (`policy` is unknown for both: nothing produces policy relations.)
    for (const axis of ["reads", "writes", "effects", "policy"] as const) {
      expect(cellFor(matrix, declaration("unseen"), axis).knowledge.precision, axis).toBe(
        "unknown",
      );
    }
    for (const axis of ["reads", "writes", "effects"] as const) {
      expect(cellFor(matrix, declaration("seen"), axis).knowledge.precision, axis).toBe("exact");
    }
    // `calls` is NOT one of them. Both bodies were walked to completion with nothing
    // unresolved, so both hold a CHECKED exact empty — a missing signature is silence
    // about effects, not about calls.
    for (const name of ["seen", "unseen"] as const) {
      expect(cellFor(matrix, declaration(name), "calls").knowledge, name).toEqual({
        precision: "exact",
        relations: [],
      });
    }
    // A present signature with no effects is analyzed-and-empty, not a gap.
    expect(cellFor(matrix, declaration("seen"), "effects").knowledge).toEqual({
      precision: "exact",
      relations: [],
    });
  });
});
