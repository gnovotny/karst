import { describe, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  encodeAcceptedProjectCorrespondence,
  encodeAuthoredSiteRoster,
  type AuthoredSiteRoster,
  type DeclarationCorrespondence,
} from "@karst/atlas";
import {
  deriveColdSemanticProject,
  normalizedSourceFileForDerivedV1,
} from "../src/project-derive.js";
import {
  deriveAuthenticatedAuthoredSiteRoster,
  deriveAuthenticatedAuthoredSiteRows,
} from "../src/authored-site-occurrences.js";
import { prepareDirectAuthoredSiteCorrespondenceV2 } from "../src/project-revision-preparer.js";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import { buildDeclIndex, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { walkAuthoredProject } from "../src/authored-project-inventory.js";

const head = (seq: number) => ({
  sessionId: "row-reuse",
  walEpoch: "epoch",
  seq,
  projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(String(seq))),
});
const source = (widgetPath = "src/widget.tsx", content = "first") => [
  {
    path: "src/App.tsx",
    source:
      'import { Widget } from "./widget"; export function App() { return <main><Widget /><Widget /></main>; }',
  },
  {
    path: widgetPath,
    source: `export function Widget() { return <section>${content}</section>; }`,
  },
  { path: "src/empty.ts", source: "" },
];
const modulePath = (row: AuthoredSiteRoster["rows"][number]) =>
  row.ref.container.kind === "module"
    ? row.ref.container.modulePath
    : row.ref.container.declaration.modulePath;

describe("authenticated per-file roster row reuse", () => {
  it("returns fresh rows in the roster's canonical declaration order", async () => {
    // Bindings in source order (Button, Dialog, Sheet) differ from the roster's order (shorter names first).
    const project = await deriveColdSemanticProject(
      [
        {
          path: "src/App.tsx",
          source:
            'import { Button, Dialog, Sheet } from "karst/catalog"; export function App() { return <main><Button /></main>; }',
        },
      ],
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      },
    );
    const fresh = deriveAuthenticatedAuthoredSiteRows(project);
    expect(fresh).toEqual(deriveAuthenticatedAuthoredSiteRoster(project, head(0)).rows);
  });

  it("reuses unchanged file rows and matches fresh roster and certificate bytes across edits", async () => {
    let sources = source();
    let project = await deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    let previous = deriveAuthenticatedAuthoredSiteRoster(project, head(0));
    for (let seq = 1; seq <= 4; seq++) {
      const freshBefore = await deriveColdSemanticProject(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const path = seq % 2 ? "src/widget.tsx" : "src/App.tsx";
      sources = sources.map((file) =>
        file.path === path
          ? {
              ...file,
              source: file.source.replace(
                seq % 2 ? /first|version\d+/ : /<main[^>]*>/,
                seq % 2 ? `version${seq}` : `<main title="${seq}">`,
              ),
            }
          : file,
      );
      const fresh = await deriveColdSemanticProject(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const files = project.files.map((file) =>
        file.path === path ? fresh.files.find((next) => next.path === path)! : file,
      );
      const next = deriveAuthenticatedAuthoredSiteRoster({ files }, head(seq));
      const oracle = deriveAuthenticatedAuthoredSiteRoster(fresh, head(seq));
      expect(encodeAuthoredSiteRoster(next)).toEqual(encodeAuthoredSiteRoster(oracle));
      for (const row of next.rows.filter((row) => modulePath(row) !== path)) {
        expect(previous.rows).toContain(row);
        expect(previous.rows.some((old) => old === row)).toBe(true);
      }
      // The row-only API retains source preorder, including empty cached files.
      expect(deriveAuthenticatedAuthoredSiteRows({ files })).toEqual(
        deriveAuthenticatedAuthoredSiteRows(fresh),
      );
      const declarations: DeclarationCorrespondence[] = previous.rows.flatMap((row) => {
        if (row.kind !== "declaration") return [];
        return row.declarations.map((ref) => ({
          previous: ref,
          next: ref,
          identity: ref.modulePath === path ? "break" : "equal",
          evidence: "name-contract",
        }));
      });
      const input = {
        previousHead: head(seq - 1),
        nextHead: head(seq),
        declarations,
      };
      const retained = await prepareDirectAuthoredSiteCorrespondenceV2({
        carriedModulePaths: [],
        ...input,
        previous: project,
        next: { files },
      });
      const full = await prepareDirectAuthoredSiteCorrespondenceV2({
        carriedModulePaths: [],
        ...input,
        previous: freshBefore,
        next: fresh,
      });
      expect(encodeAcceptedProjectCorrespondence(retained.correspondence)).toEqual(
        encodeAcceptedProjectCorrespondence(full.correspondence),
      );
      expect(retained.ambiguity).toEqual(full.ambiguity);
      project = { ...fresh, files };
      previous = next;
    }
  });

  // An import resolves when its target module exports the name, which the module's own records
  // answer; the rows read one declaration index, so a derivation over unchanged modules finds the
  // index the previous one assembled.
  it("assembles one declaration index per changed project and none for an unchanged one", async () => {
    const assembled = (run: () => unknown) => {
      let count = 0;
      const slot = globalThis as { __karstWorkSinkV1?: unknown };
      const prior = slot.__karstWorkSinkV1;
      slot.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          if (name === "nf-core.decl-index.assembled") count += amount;
        },
        span() {},
        mark() {},
      };
      try {
        run();
      } finally {
        slot.__karstWorkSinkV1 = prior;
      }
      return count;
    };
    const before = await deriveColdSemanticProject(source(), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(assembled(() => deriveAuthenticatedAuthoredSiteRows(before))).toBeLessThanOrEqual(1);
    expect(assembled(() => deriveAuthenticatedAuthoredSiteRows(before))).toBe(0);
    const edited = await deriveColdSemanticProject(source("src/widget.tsx", "second"), {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const files = edited.files.map(
      (file) =>
        before.files.find((prior) => prior.path === file.path && file.path !== "src/widget.tsx") ??
        file,
    );
    expect(assembled(() => deriveAuthenticatedAuthoredSiteRows({ files }))).toBe(1);
    expect(assembled(() => deriveAuthenticatedAuthoredSiteRows({ files }))).toBe(0);
  });

  it("keeps a package import's resolution when a project module exports the same name", async () => {
    const app = {
      path: "src/App.tsx",
      source:
        'import { Widget } from "widget-package"; export function App() { return <Widget />; }',
    };
    const before = await deriveColdSemanticProject([app], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    for (const [seq, path] of ["src/widget.tsx", "src/moved.tsx", null].entries()) {
      const sources =
        path === null
          ? [app]
          : [app, { path, source: "export function Widget() { return <section />; }" }];
      const fresh = await deriveColdSemanticProject(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const files = [before.files[0]!, ...fresh.files.filter((file) => file.path !== app.path)];
      const changed = deriveAuthenticatedAuthoredSiteRoster({ files }, head(seq + 1));
      const oracle = deriveAuthenticatedAuthoredSiteRoster(fresh, head(seq + 1));
      expect(encodeAuthoredSiteRoster(changed)).toEqual(encodeAuthoredSiteRoster(oracle));
      const widget = changed.rows.find(
        (row) => modulePath(row) === app.path && row.kind === "element",
      )!;
      expect(widget).toMatchObject({ head: { binding: { modulePath: app.path } } });
    }
  });

  it("keeps source spans distinct for equal NF and refuses copied provenance after warming", async () => {
    const sources = source();
    const before = await deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const original = deriveAuthenticatedAuthoredSiteRoster(before, head(0));
    const padded = await deriveColdSemanticProject(
      sources.map((file) => ({ ...file, source: `\n\n${file.source}` })),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const changed = deriveAuthenticatedAuthoredSiteRoster(padded, head(0));
    expect(padded.files.map((file) => file.module.nf.id)).toEqual(
      before.files.map((file) => file.module.nf.id),
    );
    expect(changed.rosterId).not.toBe(original.rosterId);
    expect(changed.rows.some((row) => original.rows.some((old) => old === row))).toBe(false);
    const normalized = before.files.map(normalizedSourceFileForDerivedV1);
    expect(() =>
      deriveAuthenticatedAuthoredSiteRoster(
        { files: normalized.map((file) => ({ ...file })) },
        head(1),
      ),
    ).toThrow(/not authenticated/);
    expect(() =>
      deriveAuthenticatedAuthoredSiteRoster(
        { files: before.files.map((file) => ({ ...file })) },
        head(1),
      ),
    ).toThrow(/no normalized-source provenance/);
  });
});

describe("one declaration-index part per module across its callers", () => {
  const files = [
    {
      path: "src/App.tsx",
      source:
        'import { Widget } from "./widget"; export function App() { return <main><Widget /></main>; }',
    },
    {
      path: "src/widget.tsx",
      source:
        'import { label } from "./util"; export function Widget() { return <section>{label()}</section>; }',
    },
    { path: "src/util.ts", source: 'export function label() { return "a"; }' },
  ];
  /** Counts `nf-core.decl-index.part-built` while `run` runs. */
  const partsBuilt = (run: () => void): number => {
    const slot = globalThis as { __karstWorkSinkV1?: unknown };
    const prior = slot.__karstWorkSinkV1;
    let built = 0;
    slot.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "nf-core.decl-index.part-built") built += amount;
      },
      span() {},
      mark() {},
    };
    try {
      run();
    } finally {
      slot.__karstWorkSinkV1 = prior;
    }
    return built;
  };

  const derive = (sources: typeof files) =>
    // A cold derivation that keeps an unresolved import for retry instead of refusing it.
    deriveColdSemanticProject(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      observeParseVisit: () => {},
    });
  type Project = Awaited<ReturnType<typeof derive>>;
  const subsets = (project: Project) => ({
    app: { files: project.files.filter((file) => file.path === "src/App.tsx") },
    // The admission walk's shape: the edited module, its import target as binding context, whose
    // own import names a module outside the set.
    context: { files: project.files.filter((file) => file.path !== "src/util.ts") },
  });

  /**
   * After a whole-project index (the owner's: each module's own bindings, those kept unresolved
   * marked), the rows, the walk and the whole index again build no part, and the rows and the
   * walk's element sites equal a cold derivation's.
   */
  const callersShareParts = async (sources: typeof files) => {
    const project = await derive(sources);
    const whole = () =>
      buildDeclIndex(
        project.files.map((file) => {
          const unresolved = normalizedSourceFileForDerivedV1(file).unresolvedProjectImports ?? [];
          return {
            path: file.path,
            module: file.module.nf,
            imports: file.imports.map((binding) => ({
              ...binding,
              resolved: !unresolved.some((row) => row.local === binding.local),
            })),
          };
        }),
      );
    whole();
    const { app, context } = subsets(project);
    let rows: ReturnType<typeof deriveAuthenticatedAuthoredSiteRows> = [];
    let walk: ReturnType<typeof walkAuthoredProject> | undefined;
    expect(
      partsBuilt(() => {
        rows = deriveAuthenticatedAuthoredSiteRows(app, context);
        walk = walkAuthoredProject(app, context);
        whole();
      }),
    ).toBe(0);
    const cold = subsets(await derive(sources));
    expect(rows).toEqual(deriveAuthenticatedAuthoredSiteRows(cold.app, cold.context));
    expect(walk!.elementSites).toEqual(walkAuthoredProject(cold.app, cold.context).elementSites);
    expect(walk!.elementSites.length).toBeGreaterThan(0);
    return project;
  };

  it("a subset's rows and walk reuse the whole index's parts and equal a cold derivation", () =>
    callersShareParts(files));

  it("a binding kept unresolved does not split a module's part between its callers", async () => {
    const project = await callersShareParts([
      {
        path: "src/App.tsx",
        source:
          'import { Widget, Gone } from "./widget"; export function App() { return <main onClick={() => Gone()}><Widget /></main>; }',
      },
      ...files.slice(1),
    ]);
    const app = project.files.find((file) => file.path === "src/App.tsx")!;
    expect(
      normalizedSourceFileForDerivedV1(app).unresolvedProjectImports?.map((row) => row.local),
    ).toEqual(["Gone"]);
  });
});
