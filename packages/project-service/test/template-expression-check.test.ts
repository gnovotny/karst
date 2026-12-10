import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildCanonicalProjectSource } from "@karst/atlas";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  acceptedSourceAuthorImportableMembership,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-session";
import { emitProjectDialectDts } from "@karst/nf-transform";
import type { ExpressionSlotFact, ScopeBindingFact } from "@karst/nf-core";
import { installedCheckerProjectDialectV1 } from "@karst/ts-checker";
import type { TemplateExpressionLaunchV1 } from "../src/template-expression-check.js";
import { nodeProcessLauncher, nodeRuntimePaths } from "@karst/os/node";
import type { LaunchInput, ProcessLauncher } from "@karst/os";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  createTemplateExpressionCheckerV1,
  synthesizeTemplateExpressionSnippetV1,
  TemplateExpressionRequestError,
  type TemplateExpressionCheckerV1,
  type TemplateExpressionFillV1,
} from "../src/template-expression-check.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  testCheckerInputs,
  testProjectDependencies,
} from "./project-dependencies-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const ROW: ScopeBindingFact = {
  name: "row",
  type: {
    kind: "object",
    members: {
      name: { kind: "string" },
      owner: { kind: "nullable", inner: { kind: "object", members: { name: { kind: "string" } } } },
    },
  },
};
const FILTER: ExpressionSlotFact = { params: [ROW], result: { kind: "boolean" } };
const SCOPE: readonly ScopeBindingFact[] = [{ name: "query", type: { kind: "string" } }];

const fill = (
  source: string,
  overrides: Partial<TemplateExpressionFillV1> = {},
): TemplateExpressionFillV1 => ({
  slot: "filter",
  source,
  slotType: FILTER,
  scope: SCOPE,
  ...overrides,
});

let root: string;
let checker: TemplateExpressionCheckerV1;
let expressionLaunch: TemplateExpressionLaunchV1;
/** The launch `checker` runs on. */
let checkerLaunch: TemplateExpressionLaunchV1;
const workdirs: string[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-template-check-"));
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  const dialect = installedCheckerProjectDialectV1(
    emitProjectDialectDts(createProjectCatalogServing().servingProjection),
  );
  checkerLaunch = installedTypeCheckerAuthority(...testCheckerInputs(installed), dialect, "tsrs");
  expressionLaunch = installedTypeCheckerAuthority(
    await testProjectDependencies(root),
    false,
    dialect,
    "tsrs",
  );
  checker = createTemplateExpressionCheckerV1(checkerLaunch, {
    checker: "tsrs",
    paths: {
      homeDirectory: () => nodeRuntimePaths.homeDirectory(),
      scratchDirectory: (prefix) => {
        const dir = nodeRuntimePaths.scratchDirectory(prefix);
        workdirs.push(dir);
        return dir;
      },
    },
  });
}, 60_000);

afterAll(async () => {
  await checker?.close();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

describe("template expression snippet checker", () => {
  it("synthesizes one function per fill with scope bindings as typed parameters", () => {
    const snippet = synthesizeTemplateExpressionSnippetV1({
      prelude: "type Tag = string;",
      fills: [fill("(row) => row.name.includes(query)")],
    });
    expect(snippet.source).toBe(
      [
        "type Tag = string;",
        "function __karst_fill_0(query: string): void {",
        "  const __karst_slot: (row: { name: string; owner: { name: string } | null }) => boolean = (",
        "(row) => row.name.includes(query)",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    expect(snippet.spans).toEqual([{ first: 2, last: 6, fillLine: 4, fillLines: 1 }]);
  });

  it("refuses source that is not exactly one expression", () => {
    expect(() =>
      synthesizeTemplateExpressionSnippetV1({ fills: [fill("true); } function x() { (1")] }),
    ).toThrow(TemplateExpressionRequestError);
    expect(() => synthesizeTemplateExpressionSnippetV1({ fills: [fill("a; b")] })).toThrow(
      TemplateExpressionRequestError,
    );
  });

  it("identifies each snippet candidate by its complete source manifest id", async () => {
    const candidates: unknown[] = [];
    const observeCandidate = (row: unknown): void => {
      if ((row as { kind?: unknown })?.kind === "checker-candidate-verdict") candidates.push(row);
    };
    const timingChannel = channel("karst.installed.measurement.v1");
    timingChannel.subscribe(observeCandidate);
    const request = { fills: [fill("(row) => row.name === query")] };
    try {
      // The first check opens the basis and checks one candidate; the repeat reuses its verdict.
      expect((await checker.check(request)).kind).toBe("checked");
      expect((await checker.check(request)).kind).toBe("checked");
    } finally {
      timingChannel.unsubscribe(observeCandidate);
    }
    const encoder = new TextEncoder();
    const manifestId = async (files: readonly Readonly<{ path: string; source: string }>[]) =>
      (
        await buildCanonicalProjectSource({
          revision: 1,
          files: files.map(({ path, source }) => ({
            path,
            kind: "module" as const,
            bytes: encoder.encode(source),
          })),
        })
      ).manifest.manifestId;
    const basis = { path: "template-checks/basis.ts", source: "export {};\n" };
    const snippet = {
      path: "template-checks/fills.tsx",
      source: synthesizeTemplateExpressionSnippetV1(request).source,
    };
    const candidateId = await manifestId([basis, snippet]);
    expect(candidateId).toMatch(/^sm1_b3:[0-9a-f]{32}$/u);
    expect(candidates).toMatchObject([{ sourceManifestId: candidateId }]);
  }, 60_000);

  it("refuses a misspelled member with the slot named, and accepts the correct spelling", async () => {
    const outcome = await checker.check({
      fills: [fill("(row) => row.nmae === query"), fill("(row) => row.name === query")],
    });
    expect(outcome.kind).toBe("checked");
    if (outcome.kind !== "checked") return;
    expect(outcome.results[0]).toMatchObject({
      ok: false,
      code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
      slot: "filter",
      checker: "tsrs",
      repair: { id: "fix-template-fill", params: { slot: "filter", checker: "tsrs" } },
    });
    const [diagnostic] = outcome.results[0]!.ok === false ? outcome.results[0]!.diagnostics : [];
    expect(diagnostic).toMatchObject({ tsCode: 2339, at: { line: 1, col: 14 } });
    expect(outcome.results[1]).toEqual({ ok: true });
    // Separate workdir from any gate backend: the checker created exactly one of its own.
    expect(workdirs).toHaveLength(1);
  }, 60_000);

  it("reports an unresolved binding as KST_TEMPLATE_FILL_SCOPE_MISMATCH with the binding named", async () => {
    const outcome = await checker.check({ fills: [fill("(row) => row.name === qeury")] });
    expect(outcome).toMatchObject({
      kind: "checked",
      results: [
        { ok: false, code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH", slot: "filter", binding: "qeury" },
      ],
    });
  }, 60_000);

  it("checks a grammar expression on a checker-only slot through the caller's prelude", async () => {
    const opaqueRow: ExpressionSlotFact = {
      params: [{ name: "row", type: { kind: "opaque", text: "ProjectRow" } }],
      result: { kind: "boolean" },
    };
    const prelude = "interface ProjectRow { readonly title: string; readonly done: boolean }";
    const outcome = await checker.check({
      prelude,
      fills: [
        fill("(row) => row.done && row.title.includes(query)", { slotType: opaqueRow }),
        fill("(row) => row.titel === query", { slotType: opaqueRow }),
      ],
    });
    expect(outcome).toMatchObject({
      kind: "checked",
      results: [
        { ok: true },
        { ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "filter" },
      ],
    });
  }, 60_000);

  it("covers a RecordPage child's URL accessor using the installed snippet checker", async () => {
    const snapshot: ProjectSnapshotV3 = {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: {
        sessionId: "session:template-check",
        walEpoch: "epoch:template-check",
        seq: 1,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      derivationContextId: `dc1_b3:${"a".repeat(32)}`,
    };
    const sources = [
      {
        path: "src/app.tsx",
        source:
          'import { createRouter } from "@solidjs/router";\n' +
          "function Landing() { return <main>Landing</main>; }\n" +
          'const Router = createRouter({ routes: [{ path: "/", component: Landing }] });\n' +
          "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
      },
      {
        path: "src/schema.ts",
        source:
          'import { collection } from "karst/db"; export const Projects = collection("projects", { title: { type: "text", required: true } });',
      },
    ];
    const acceptedNorm = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    });
    const filler = createProjectTemplateFillerV1({
      templates: {
        library: libraryTemplateRecords(),
        serving: createProjectCatalogServing().servingProjection,
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        expressionLaunch: async () => ({ launch: expressionLaunch, checker: "tsrs" as const }),
      },
      currentSnapshot: () => snapshot,
      acceptedNormProject: async () => ({ kind: "available", project: acceptedNorm }),
      normalize: (files) =>
        normalizeProjectSourcesForDerive(files, {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          authorImportableMembership: acceptedSourceAuthorImportableMembership(),
        }),
      history: {
        readCatalogRecords: () => new Map(),
        readHistoryPage: () => Promise.reject(new Error("no accepted history")),
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            material: {
              source: {
                files: sources.map((file) => ({
                  path: file.path,
                  bytes: new TextEncoder().encode(file.source),
                })),
              },
            },
          }) as never,
      },
    });
    try {
      const result = await filler.applySet({
        kind: "project",
        snapshot,
        fills: [
          {
            template: { library: "RecordPage" },
            fills: {
              collection: { kind: "literal", value: "projects" },
              detail: {
                kind: "child-template",
                template: { library: "RecordDetail" },
                fills: { id: { kind: "scope-binding", name: "id" } },
              },
            },
            placement: { kind: "route", path: "src/ProjectRecord.tsx" },
          },
        ],
      });
      expect(result.kind, JSON.stringify(result)).toBe("applied");
      if (result.kind === "applied")
        expect(result.fills[0], JSON.stringify(result.fills)).toMatchObject({
          covered: true,
          uncovered: [],
        });
    } finally {
      await filler.close();
    }
  }, 60_000);

  it("holds when the prelude does not type-check", async () => {
    const outcome = await checker.check({
      prelude: "const broken: number = 'x';",
      fills: [fill("(row) => true")],
    });
    expect(outcome.kind).toBe("held");
  }, 60_000);

  it("types an unannotated nested function parameter as any, as the gate does", async () => {
    // The gate drops TS7006; the snippet shares its backend and agrees.
    const outcome = await checker.check({
      fills: [fill("(row) => (function (x) { return x; })(row.name) === query")],
    });
    expect(outcome).toEqual({ kind: "checked", results: [{ ok: true }] });
  }, 60_000);

  describe("kept snippet verdicts", () => {
    const workGlobal = globalThis as { __karstWorkSinkV1?: unknown };
    /** Counts this checker's reused and checked snippets, and backend candidate verdicts. */
    function observe(): { reused: number; checked: number; candidates: number; stop(): void } {
      const counts = { reused: 0, checked: 0, candidates: 0, stop: () => {} };
      workGlobal.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "project-service.template-expression-check.reused") counts.reused += amount;
          if (name === "project-service.template-expression-check.checked")
            counts.checked += amount;
        },
        span: () => {},
        mark: () => {},
      };
      const timingChannel = channel("karst.installed.measurement.v1");
      const onRow = (row: unknown): void => {
        if ((row as { kind?: unknown })?.kind === "checker-candidate-verdict")
          counts.candidates += 1;
      };
      timingChannel.subscribe(onRow);
      counts.stop = () => timingChannel.unsubscribe(onRow);
      return counts;
    }
    let counts: ReturnType<typeof observe> | undefined;
    afterEach(() => {
      counts?.stop();
      counts = undefined;
      delete workGlobal.__karstWorkSinkV1;
    });

    const opaqueRow: ExpressionSlotFact = {
      params: [{ name: "row", type: { kind: "opaque", text: "KeptRow" } }],
      result: { kind: "boolean" },
    };
    /** A request no other test checks: `tag` varies the prelude, so tests do not share verdicts. */
    const requestFor = (tag: string) => ({
      prelude: `// ${tag}\ninterface KeptRow { readonly title: string }`,
      fills: [
        fill("(row) => row.title.startsWith(query)", { slotType: opaqueRow }),
        fill("(row) => row.titel.startsWith(query)", { slot: "other", slotType: opaqueRow }),
      ],
    });

    it("an equal snippet reuses the kept verdict without a backend check", async () => {
      const request = requestFor("equal");
      counts = observe();
      const first = await checker.check(request);
      expect(first).toMatchObject({
        kind: "checked",
        results: [
          { ok: true },
          { ok: false, code: "KST_TEMPLATE_FILL_TYPE_MISMATCH", slot: "other" },
        ],
      });
      expect(counts).toMatchObject({ reused: 0, checked: 1, candidates: 1 });
      const second = await checker.check(request);
      expect(second).toEqual(first);
      expect(counts).toMatchObject({ reused: 1, checked: 1, candidates: 1 });
    }, 60_000);

    it("a reused verdict names the current request's slots", async () => {
      const request = requestFor("slot");
      await checker.check(request);
      counts = observe();
      const renamed = await checker.check({
        ...request,
        fills: [request.fills[0]!, { ...request.fills[1]!, slot: "renamed" }],
      });
      expect(counts).toMatchObject({ reused: 1, checked: 0, candidates: 0 });
      expect(renamed).toMatchObject({
        kind: "checked",
        results: [
          { ok: true },
          {
            ok: false,
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: "renamed",
            repair: { params: { slot: "renamed" } },
          },
        ],
      });
    }, 60_000);

    it("a snippet differing in one fill or in the prelude is checked", async () => {
      const request = requestFor("differing");
      await checker.check(request);
      counts = observe();
      const changedFill = await checker.check({
        ...request,
        fills: [request.fills[0]!, fill("(row) => row.title === query", { slotType: opaqueRow })],
      });
      expect(changedFill).toEqual({ kind: "checked", results: [{ ok: true }, { ok: true }] });
      const changedPrelude = await checker.check({
        ...request,
        prelude: "// differing\ninterface KeptRow { readonly titel: string }",
      });
      expect(changedPrelude).toMatchObject({
        kind: "checked",
        results: [{ ok: false, slot: "filter" }, { ok: true }],
      });
      expect(counts).toMatchObject({ reused: 0, checked: 2, candidates: 2 });
    }, 60_000);

    it("a held check keeps nothing", async () => {
      const held = { prelude: "const kept: number = 'x';", fills: [fill("(row) => true")] };
      counts = observe();
      expect((await checker.check(held)).kind).toBe("held");
      expect((await checker.check(held)).kind).toBe("held");
      expect(counts).toMatchObject({ reused: 0, checked: 2, candidates: 2 });
    }, 60_000);

    it("keeps at most 32 verdicts, least recently used first out", async () => {
      const numbered = (index: number) => ({
        fills: [fill(`(row) => row.name === "kept-${index}"`)],
      });
      for (let index = 0; index <= 32; index += 1) await checker.check(numbered(index));
      counts = observe();
      await checker.check(numbered(32));
      await checker.check(numbered(0));
      expect(counts).toMatchObject({ reused: 1, checked: 1 });
    }, 120_000);

    it("a held prepare empties the store", async () => {
      // Kills the snippet backend's server on its next diagnostic query once armed.
      let armed = false;
      const launcher: ProcessLauncher = Object.freeze({
        launch(input: LaunchInput) {
          const launched = nodeProcessLauncher.launch(input);
          if (input.stdin !== "pipe") return launched;
          const stdin = launched.stdin!;
          const write = stdin.write.bind(stdin) as (chunk: unknown, ...rest: unknown[]) => boolean;
          stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
            if (armed && String(chunk).includes('"method":"textDocument/diagnostic"')) {
              armed = false;
              launched.kill("SIGKILL");
              return true;
            }
            return write(chunk, ...rest);
          }) as typeof stdin.write;
          return launched;
        },
        signal: (processId: number, signal: NodeJS.Signals) =>
          nodeProcessLauncher.signal(processId, signal),
      });
      const held = createTemplateExpressionCheckerV1(checkerLaunch, { checker: "tsrs", launcher });
      const request = requestFor("held-prepare");
      try {
        const first = await held.check(request);
        expect(first.kind).toBe("checked");
        counts = observe();
        expect(await held.check(request)).toEqual(first);
        expect(counts).toMatchObject({ reused: 1, checked: 0 });
        armed = true;
        expect((await held.check(requestFor("held-prepare-other"))).kind).toBe("held");
        expect(await held.check(request)).toEqual(first);
        expect(counts).toMatchObject({ reused: 1, checked: 2 });
      } finally {
        await held.close();
      }
    }, 120_000);

    it("a new checker on the same authority checks again and returns the same verdict", async () => {
      const request = requestFor("new-checker");
      const kept = await checker.check(request);
      const fresh = createTemplateExpressionCheckerV1(checkerLaunch, { checker: "tsrs" });
      try {
        counts = observe();
        expect(await fresh.check(request)).toEqual(kept);
        expect(counts).toMatchObject({ reused: 0, checked: 1, candidates: 1 });
      } finally {
        await fresh.close();
      }
    }, 60_000);
  });

  // A measurement: runs only under KARST_RECORD_MEASUREMENTS=1 (docs/guides/testing.md).
  it.runIf(process.env.KARST_RECORD_MEASUREMENTS === "1")(
    "measures warm single-fill latency",
    async () => {
      const durations: number[] = [];
      for (let index = 0; index < 50; index += 1) {
        const started = performance.now();
        const outcome = await checker.check({
          fills: [fill(`(row) => row.name.includes(query) || row.name === "v${index}"`)],
        });
        durations.push(performance.now() - started);
        expect(outcome).toEqual({ kind: "checked", results: [{ ok: true }] });
      }
      durations.sort((a, b) => a - b);
      const median = durations[Math.floor(durations.length / 2)]!;
      const p95 = durations[Math.ceil(durations.length * 0.95) - 1]!;
      console.info(
        `template snippet warm latency over 50 checks: median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
      );
      expect(workdirs).toHaveLength(1);
    },
    120_000,
  );
});
