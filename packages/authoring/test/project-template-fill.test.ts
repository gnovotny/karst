import { describe, expect, it } from "vitest";
import { issueCatalogSourceEvidenceV1 } from "../src/catalog-source-evidence.js";
import {
  assignIdsSync,
  fillTemplate,
  placeFilledTemplate,
  prepareTemplate,
  type ProjectSource,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { moduleStatements, NO_CATALOG_RECORDS_V1, type NormNode } from "@karst/nf-core";
import { SideEffectImport } from "@karst/nf-core/nodes";
import {
  applyNfOperationsV1,
  catalogRecordsOfFilesV1,
  isKeptNfOutcomeV1,
  nfOutcomeParityV1,
  nfOutcomeWrittenSourcesV1,
  type NfNodeHandleV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import { normalizeProjectModules, validateNormalizedProjectV1 } from "@karst/nf-transform/project";
import { issueTrustedNfOperandV1 } from "../../nf-transform/src/nf-operations/trusted.js";
import { assemblyRecordFixture } from "../../nf-transform/test/support/assembly-record.js";
import { acceptedSourceAuthorImportableMembership } from "../src/accepted-source-membership.js";
import {
  normalizeOptionsForDerive,
  normalizeProjectSourcesForDerive,
} from "../src/project-derive.js";
import {
  deriveProjectOperationsV1,
  projectTemplateFillNormalFormV1,
  projectTemplateCanSkipModuleCheckV1,
  type ProjectDirectVerdictV1,
  type ProjectOperationsServiceV1,
} from "../src/project-template-fill.js";
import { resolvedBindingsV1 } from "./support/resolved-bindings.js";

const EMPTY = {
  files: [],
  exports: new Map<string, string>(),
  autofixCount: 0,
  rewrites: [],
  classDegrades: [],
};

async function filledNodeModule(specifier: string) {
  return coveredModule(
    "src/NodePath.ts",
    `"use server";\nimport { sep } from ${JSON.stringify(specifier)};\nexport function separator() { return sep; }\n`,
  );
}

/** A covered fill that creates one module: models the installed service's result, constructed during its gate execution. */
async function coveredModule(path: string, source: string) {
  const files = [{ path, source }];
  const norm = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    nodeBuiltinImports: "admitted",
  });
  const file = norm.files[0]!;
  const filled: Extract<
    Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
    { kind: "applied" }
  > = {
    kind: "applied",
    files,
    covered: true,
    unqualified: false,
    libraryPaths: files.map((file) => file.path),
    templates: [],
    modules: [],
    change: {
      kind: "source-change",
      version: 1,
      changes: [
        {
          operation: "create-source-unit",
          path: file.path,
          source: new TextEncoder().encode(files[0]!.source),
        },
      ],
    },
    outcome: {
      kind: "applied",
      verification: "trusted",
      files: norm.files,
      changed: [{ path: file.path, created: true, file, text: files[0]!.source }],
      operations: [],
      aliases: {},
    },
  };
  return filled;
}

/** A project holding two templates; `readRows` is a `karst/db` helper only a server function reaches. */
const TEMPLATE_PROJECT: ProjectSource = [
  {
    path: "src/templates/greeting.ts",
    source:
      'import { hole } from "karst/templates";\nexport const greeting = hole<string>("text");\n',
  },
  {
    path: "src/templates/rows.ts",
    source:
      'import { find } from "karst/db";\nimport { hole } from "karst/templates";\n' +
      "export async function readRows() {\n" +
      '  const label = hole<string>("label");\n' +
      '  return { label, rows: await find({ collection: "items" }) };\n}\n',
  },
  {
    path: "src/operations.ts",
    source:
      'import { readRows } from "./templates/rows";\n' +
      'export async function listRows() {\n  "use server";\n  return readRows();\n}\n',
  },
];
let templateProject: ReturnType<typeof normalizeProjectSourcesForDerive> | undefined;

/**
 * A fill service result over a real filler run: the template filler issues the operand and the
 * executor records the `trusted` outcome. `flags` are the service's coverage and qualification.
 */
async function trustedTemplateFill(
  templatePath: string,
  name: string,
  fills: Readonly<Record<string, TemplateFillValue>>,
  path: string,
  flags: { readonly covered: boolean; readonly unqualified: boolean },
) {
  const accepted = await (templateProject ??= normalizeProjectSourcesForDerive(TEMPLATE_PROJECT, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  }));
  const prepared = prepareTemplate(
    accepted.files.find((file) => file.path === templatePath)!,
    name,
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  const fill = fillTemplate(prepared.table, fills, {
    program: null,
    instanceKey: "a",
    modules: accepted.files,
  });
  if (fill.kind !== "filled" || !fill.covered) throw new Error(JSON.stringify(fill));
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: accepted.files,
    operations: placeFilledTemplate(fill, { kind: "module", path, export: "named" }),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  expect(isKeptNfOutcomeV1(outcome)).toBe(true);
  expect(outcome.verification).toBe("trusted");
  const sources = nfOutcomeWrittenSourcesV1(outcome, TEMPLATE_PROJECT);
  const created = outcome.changed.find((row) => row.path === path)!;
  const filled: Extract<
    Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
    { kind: "applied" }
  > = {
    kind: "applied",
    files: sources,
    ...flags,
    libraryPaths: [],
    templates: [],
    modules: [],
    change: {
      kind: "source-change",
      version: 1,
      changes: [
        {
          operation: "create-source-unit",
          path,
          source: new TextEncoder().encode(created.text),
        },
      ],
    },
    outcome,
  };
  return { filled, accepted, sources };
}

describe("gate-owned project fill derivation", () => {
  it.each(["node:path", "path"])(
    "enforces the gate's refused Node policy for %s before consuming covered NF",
    async (specifier) => {
      const filled = await filledNodeModule(specifier);
      let entered = false;
      await expect(
        deriveProjectOperationsV1(filled, EMPTY, { nodeBuiltinImports: "refused" }, async () => {
          entered = true;
        }),
      ).rejects.toMatchObject({
        code: "KST_NODE_BUILTIN_IMPORT",
        repair: {
          id: "replace-node-builtin-import",
          params: {
            specifier,
            setting: "execution.nodeBuiltinImports",
            candidateFile: "src/NodePath.ts",
          },
        },
      });
      expect(entered).toBe(false);
      expect(projectTemplateFillNormalFormV1(filled.files)).toBeUndefined();
    },
  );

  it("uses the gate's admitted normal form only within its own assessment", async () => {
    const filled = await filledNodeModule("node:path");
    const result = await deriveProjectOperationsV1(
      filled,
      EMPTY,
      { nodeBuiltinImports: "admitted" },
      async (current) => {
        expect(projectTemplateFillNormalFormV1(filled.files, current)?.files[0]).toBe(
          filled.outcome.files[0],
        );
        return "derived";
      },
    );
    expect(result).toEqual({
      value: "derived",
      skippedChecks: { normalization: ["src/NodePath.ts"], moduleTypeChecks: [] },
    });
    expect(projectTemplateFillNormalFormV1(filled.files)).toBeUndefined();
  });
  it("refuses a covered fill whose placements create src/a.ts and src/a.tsx (KST_MODULE_PATH_INVALID module-twin)", async () => {
    // Two template entries of one fill set, each placed in a new module: the planner checks each against existing modules only.
    const files = [
      { path: "src/a.ts", source: "export const first = 1;\n" },
      { path: "src/a.tsx", source: "export const second = 2;\n" },
    ];
    const norm = await normalizeProjectSourcesForDerive([files[0]!], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const twin = await normalizeProjectSourcesForDerive([files[1]!], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const created = [norm.files[0]!, twin.files[0]!].map((file, index) => ({
      path: file.path,
      created: true,
      file,
      text: files[index]!.source,
    }));
    const filled: Extract<
      Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
      { kind: "applied" }
    > = {
      kind: "applied",
      files,
      covered: true,
      unqualified: false,
      libraryPaths: files.map((file) => file.path),
      templates: [],
      modules: [],
      change: {
        kind: "source-change",
        version: 1,
        changes: [
          {
            operation: "create-source-unit",
            path: files[0]!.path,
            source: new TextEncoder().encode(files[0]!.source),
          },
          {
            operation: "create-source-unit",
            path: files[1]!.path,
            source: new TextEncoder().encode(files[1]!.source),
          },
        ],
      },
      outcome: {
        kind: "applied",
        verification: "trusted",
        files: created.map((row) => row.file),
        changed: created,
        operations: [],
        aliases: {},
      },
    };
    let entered = false;
    await expect(
      deriveProjectOperationsV1(filled, EMPTY, { nodeBuiltinImports: "admitted" }, async () => {
        entered = true;
      }),
    ).rejects.toMatchObject({
      code: "KST_MODULE_PATH_INVALID",
      repair: {
        id: "fix-path",
        params: { path: "src/a.tsx", reason: "module-twin", otherPath: "src/a.ts" },
      },
    });
    expect(entered).toBe(false);
  });

  it("refuses a covered fill's collection that takes a SQLite-reserved table name (KST_COLLECTION_NAME_RESERVED)", async () => {
    const filled = await coveredModule(
      "src/Things.ts",
      'import { collection } from "karst/db";\nexport const Things = collection("sqlite_thing", { title: { type: "text" } });\n',
    );
    await expect(
      deriveProjectOperationsV1(
        filled,
        EMPTY,
        { nodeBuiltinImports: "admitted", databaseEngine: "sqlite" },
        async () => {},
      ),
    ).rejects.toMatchObject({
      code: "KST_COLLECTION_NAME_RESERVED",
      repair: { params: { collection: "sqlite_thing", candidateFile: "src/Things.ts" } },
    });
  });

  it.each([
    { covered: false, unqualified: false },
    { covered: true, unqualified: true },
  ])(
    "keeps a recorded trusted fill's NF when covered is $covered and unqualified is $unqualified",
    async (flags) => {
      const { filled, accepted, sources } = await trustedTemplateFill(
        "src/templates/greeting.ts",
        "greeting",
        { text: { kind: "literal", value: "hi" } },
        "src/greeting.ts",
        flags,
      );
      // Assert mode (every Vitest lane) also normalizes the kept batch cold inside the derivation.
      expect(process.env["KARST_NF_PARITY"]).toBe("assert");
      const options = normalizeOptionsForDerive({
        nodeBuiltinImports: "admitted",
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      });
      expect(
        nfOutcomeParityV1(filled.outcome, sources, {
          ...options,
          catalogRecords: NO_CATALOG_RECORDS_V1,
        }).kind,
      ).toBe("equal");
      const result = await deriveProjectOperationsV1(
        filled,
        accepted,
        { nodeBuiltinImports: "admitted" },
        async (current) => {
          const created = filled.outcome.changed.find((row) => row.path === "src/greeting.ts")!;
          expect(
            projectTemplateFillNormalFormV1(
              sources.filter((file) => file.path === "src/greeting.ts"),
              current,
            )?.files[0],
          ).toBe(created.file);
          // Not covered: the new module keeps its own type check.
          expect(projectTemplateCanSkipModuleCheckV1(created.path, created.text, current)).toBe(
            false,
          );
        },
      );
      expect(result.skippedChecks).toEqual({
        normalization: ["src/greeting.ts"],
        moduleTypeChecks: [],
      });
    },
  );

  it.each([
    { covered: false, unqualified: false },
    { covered: true, unqualified: true },
  ])(
    "runs the kept-path placement check for covered $covered, unqualified $unqualified (KST_SERVER_FUNCTION_INVALID)",
    async (flags) => {
      // The filled helper reads karst/db, and no server function reaches the new copy.
      const { filled, accepted } = await trustedTemplateFill(
        "src/templates/rows.ts",
        "readRows",
        { label: { kind: "literal", value: "rows" } },
        "src/rows.ts",
        flags,
      );
      let entered = false;
      await expect(
        deriveProjectOperationsV1(
          filled,
          accepted,
          { nodeBuiltinImports: "admitted" },
          async () => {
            entered = true;
          },
        ),
      ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
      expect(entered).toBe(false);
    },
  );

  /** A trusted fill of `fillAndEdit`: a template of `TEMPLATE_PROJECT` filled into a new module. */
  interface TemplateFillV1 {
    readonly template: string;
    readonly name: string;
    readonly fills: Readonly<Record<string, TemplateFillValue>>;
    readonly path: string;
  }
  const GREETING: TemplateFillV1 = {
    template: "src/templates/greeting.ts",
    name: "greeting",
    fills: { text: { kind: "literal", value: "hi" } },
    path: "src/filled.ts",
  };
  /** `readRows` filled into `src/rows.ts`: a `karst/db` helper no server function reaches (KST_SERVER_FUNCTION_INVALID). */
  const ROWS: TemplateFillV1 = {
    template: "src/templates/rows.ts",
    name: "readRows",
    fills: { label: { kind: "literal", value: "rows" } },
    path: "src/rows.ts",
  };

  /**
   * One executor batch over `TEMPLATE_PROJECT` and `page`: `withFill` (`GREETING` by default)
   * filled into its module unless it is false, then `edit` on the page.
   */
  async function fillAndEdit(
    pages: ProjectSource,
    edits: (
      at: (path: string, pick: (node: NormNode) => boolean) => NfNodeHandleV1,
    ) => readonly NfOperationV1[],
    withFill: TemplateFillV1 | false = GREETING,
  ) {
    const project = [...TEMPLATE_PROJECT, ...pages];
    const accepted = await normalizeProjectSourcesForDerive(project, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const template = withFill === false ? GREETING : withFill;
    const prepared = prepareTemplate(
      accepted.files.find((file) => file.path === template.template)!,
      template.name,
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    const fill = fillTemplate(prepared.table, template.fills, {
      program: null,
      instanceKey: "a",
      modules: accepted.files,
    });
    if (fill.kind !== "filled" || !fill.covered) throw new Error(JSON.stringify(fill));
    const at = (path: string, pick: (node: NormNode) => boolean): NfNodeHandleV1 => {
      const found: NormNode[] = [];
      const visit = (node: NormNode): void => {
        if (pick(node)) found.push(node);
        node.children.forEach(visit);
      };
      visit(accepted.files.find((file) => file.path === path)!.nf);
      return { kind: "node", path, id: found[0]!.id };
    };
    const outcome = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: accepted.files,
      entryPath: "src/app.tsx",
      operations: [
        ...(withFill
          ? placeFilledTemplate(fill, { kind: "module", path: template.path, export: "named" })
          : []),
        ...edits(at),
      ],
    });
    if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
    const sources = nfOutcomeWrittenSourcesV1(outcome, project);
    // Derivation does not read the source change; it names one module the batch wrote.
    const written = withFill
      ? outcome.changed.find((row) => row.path === template.path)!
      : outcome.changed[0]!;
    const filled: Extract<
      Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
      { kind: "applied" }
    > = {
      kind: "applied",
      files: sources,
      covered: false,
      unqualified: false,
      libraryPaths: [],
      templates: [],
      modules: [],
      change: {
        kind: "source-change",
        version: 1,
        changes: [
          {
            operation: "create-source-unit",
            path: written.path,
            source: new TextEncoder().encode(written.text),
          },
        ],
      },
      outcome,
    };
    const changed = sources.filter((file) => outcome.changed.some((row) => row.path === file.path));
    return { filled, accepted, sources, changed };
  }

  const element = (tag: string) => (node: NormNode) =>
    node.kind === "Element" && node.atoms[0] === tag;

  /** `run`'s work counts, with the NF parity assert off (it normalizes the whole project). */
  async function counted<T>(
    run: () => Promise<T>,
  ): Promise<{ value: T; counts: Map<string, number> }> {
    const counts = new Map<string, number>();
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    const parity = process.env["KARST_NF_PARITY"];
    delete process.env["KARST_NF_PARITY"];
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    try {
      return { value: await run(), counts };
    } finally {
      delete sink.__karstWorkSinkV1;
      if (parity !== undefined) process.env["KARST_NF_PARITY"] = parity;
    }
  }

  it("a trusted fill and an element edit normalize only the edited module", async () => {
    const home = {
      path: "src/Home.tsx",
      source: "export function Home() {\n  return <h1>Hello</h1>;\n}\n",
    };
    const { filled, accepted, sources, changed } = await fillAndEdit([home], (at) => [
      {
        kind: "jsx.property.set",
        target: at(home.path, element("h1")),
        name: "title",
        valueExpression: '"Welcome"',
      },
    ]);
    expect(filled.outcome.verification).toBe("direct");
    expect(filled.outcome.directPaths).toEqual([home.path]);
    const derive = () =>
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
        Promise.resolve(projectTemplateFillNormalFormV1(changed, current)),
      );
    const { value, counts } = await counted(derive);
    expect(counts.get("nf.normalize-project.modules")).toBe(1);
    expect(counts.get("nf.kept-modules.kept")).toBe(1);
    expect(counts.get("nf.kept-modules.fallback")).toBeUndefined();
    // The edited module's normalization judged KST_SERVER_FUNCTION_INVALID placement over the whole candidate.
    expect(counts.get("nf.kept-check.placement-skipped")).toBe(1);
    // The edited module was normalized; only the filled one skipped it.
    expect(value.skippedChecks.normalization).toEqual(["src/filled.ts"]);
    // With the parity assert on (as every lane sets it), the kept NF is cold normalization's.
    expect(process.env["KARST_NF_PARITY"]).toBe("assert");
    const kept = (await derive()).value!;
    const cold = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      nodeBuiltinImports: "admitted",
    });
    expect(kept.files.map((file) => [file.path, file.nf.id, file.imports])).toEqual(
      cold.files
        .filter((file) => changed.some((row) => row.path === file.path))
        .map((file) => [file.path, file.nf.id, file.imports]),
    );
  });

  it("an edited module whose text normalization refuses falls back", async () => {
    // The splice keeps the spread element's tags and the line break between them (`direct`).
    const page = {
      path: "src/m.tsx",
      source:
        "export function App(props: { rest: Record<string, string> }) {\n" +
        "  return (\n    <div {...props.rest}>\n      <b>x</b>\n    </div>\n  );\n}\n",
    };
    const { filled, accepted, changed } = await fillAndEdit([page], (at) => [
      { kind: "jsx.remove", target: at(page.path, element("b")) },
    ]);
    expect(filled.outcome.directPaths).toEqual([page.path]);
    const { value, counts } = await counted(() =>
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
        Promise.resolve(current),
      ),
    );
    expect(counts.get("nf.kept-modules.fallback")).toBe(1);
    expect(counts.get("nf.kept-modules.kept")).toBeUndefined();
    expect(value.value?.normalizationUnavailable).toBe(true);
    expect(projectTemplateFillNormalFormV1(changed, value.value)).toBeUndefined();
    expect(value.skippedChecks.normalization).toEqual([]);
    // Derivation normalizes every changed module, and refuses as without the kept modules.
    await expect(
      normalizeProjectSourcesForDerive(changed, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        nodeBuiltinImports: "admitted",
      }),
    ).rejects.toMatchObject({ code: "KST_JSX_TEXT_NOT_PRINTABLE" });
  });

  /** The kept NF of `changed` under `current` equals cold normalization of the written project. */
  async function expectColdNf(
    sources: ProjectSource,
    changed: ProjectSource,
    kept: ReturnType<typeof projectTemplateFillNormalFormV1>,
    catalogRecords = NO_CATALOG_RECORDS_V1,
  ) {
    const cold = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords,
      nodeBuiltinImports: "admitted",
    });
    expect(kept!.files.map((file) => [file.path, file.nf.id, file.imports])).toEqual(
      cold.files
        .filter((file) => changed.some((row) => row.path === file.path))
        .map((file) => [file.path, file.nf.id, file.imports]),
    );
  }

  describe("a KST_SERVER_FUNCTION_INVALID in a kept module of a direct batch", () => {
    const home = {
      path: "src/Home.tsx",
      source:
        "export function Home() {\n  return (\n    <div>\n      <h1>A</h1>\n      <p>B</p>\n    </div>\n  );\n}\n",
    };

    it("refuses when a direct module is normalized: its normalization judges placement", async () => {
      const { filled, accepted, sources } = await fillAndEdit(
        [home],
        (at) => [
          {
            kind: "jsx.property.set",
            target: at(home.path, element("h1")),
            name: "title",
            valueExpression: '"Welcome"',
          },
        ],
        ROWS,
      );
      expect(filled.outcome.directPaths).toEqual([home.path]);
      const { value, counts } = await counted(() =>
        deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
          Promise.resolve(current),
        ),
      );
      // The bounded normalization refused over the whole candidate: no NF is kept, and derivation
      // normalizes every changed module, which refuses.
      expect(counts.get("nf.kept-modules.fallback")).toBe(1);
      expect(counts.get("nf.kept-check.placement-skipped")).toBeUndefined();
      expect(value.value?.normalizationUnavailable).toBe(true);
      await expect(
        normalizeProjectSourcesForDerive(sources, {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          nodeBuiltinImports: "admitted",
        }),
      ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
    });

    it("refuses when no module is normalized: the kept check judges placement", async () => {
      const { filled, accepted } = await fillAndEdit(
        [home],
        (at) => [
          {
            kind: "jsx.move",
            target: at(home.path, element("p")),
            parent: at(home.path, element("div")),
            placement: { kind: "first" },
          },
        ],
        ROWS,
      );
      expect(filled.outcome.directPaths).toEqual([]);
      let entered = false;
      await expect(
        deriveProjectOperationsV1(
          filled,
          accepted,
          { nodeBuiltinImports: "admitted" },
          async () => {
            entered = true;
          },
        ),
      ).rejects.toMatchObject({ code: "KST_SERVER_FUNCTION_INVALID" });
      expect(entered).toBe(false);
    });
  });

  describe("a direct module's verdict from the call's tip", () => {
    // `A` imports `X`, which imports `Y`; `B` and `only` are outside their closure.
    const pages: ProjectSource = [
      {
        path: "src/a.tsx",
        source:
          'import { X } from "./x";\nexport function A() {\n' +
          "  return (\n    <div>\n      <p>a</p>\n      <X />\n    </div>\n  );\n}\n",
      },
      {
        path: "src/x.tsx",
        source:
          'import { Y } from "./y";\nexport function X() {\n' +
          "  return (\n    <span>\n      <Y />\n    </span>\n  );\n}\n",
      },
      { path: "src/y.tsx", source: "export function Y() {\n  return <i>y</i>;\n}\n" },
      {
        path: "src/b.tsx",
        source:
          "export function B() {\n  return (\n    <div>\n      <b>b</b>\n      <i>i</i>\n    </div>\n  );\n}\n" +
          "export function unused() {\n  return 1;\n}\n",
      },
      { path: "src/only.ts", source: 'import "./y";\n' },
    ];
    type At = (path: string, pick: (node: NormNode) => boolean) => NfNodeHandleV1;
    const title = (path: string, tag: string, value: string) => (at: At) => ({
      kind: "jsx.property.set" as const,
      target: at(path, element(tag)),
      name: "title",
      valueExpression: JSON.stringify(value),
    });
    // The tip: the fill and an element edit in `A`, so `A` is direct.
    const tipEdit = title("src/a.tsx", "p", "tip");

    it.each<{
      label: string;
      /** The final's operation after the tip's. */
      edit?: (at: At) => NfOperationV1 | readonly NfOperationV1[];
      /** The final's `nodeBuiltinImports`, when not the tip's. */
      nodeBuiltinImports?: "refused";
      carried: number;
      normalized: number;
    }>([
      // Carried shapes.
      {
        label: "an unchanged module",
        edit: title("src/b.tsx", "b", "B"),
        carried: 1,
        normalized: 1,
      },
      {
        label: "an unchanged module beside only kept ones",
        edit: (at) => ({
          kind: "jsx.move",
          target: at("src/b.tsx", element("i")),
          parent: at("src/b.tsx", element("div")),
          placement: { kind: "first" },
        }),
        carried: 1,
        normalized: 0,
      },
      // Normalized again.
      {
        label: "its text changed",
        edit: title("src/a.tsx", "div", "A"),
        carried: 0,
        normalized: 1,
      },
      {
        label: "its importee changed",
        edit: title("src/x.tsx", "span", "X"),
        carried: 0,
        normalized: 2,
      },
      {
        label: "a module its imports reach through another changed",
        edit: title("src/y.tsx", "i", "Y"),
        carried: 0,
        normalized: 2,
      },
      {
        label: "another module's exports changed",
        edit: (at) => ({
          kind: "declaration.remove",
          target: at("src/b.tsx", (node) => node.kind === "FuncDecl" && node.atoms[0] === "unused"),
        }),
        carried: 0,
        normalized: 1,
      },
      {
        label: "a module was added",
        edit: () => [
          { kind: "module.create", path: "src/new.ts" },
          {
            kind: "declaration.create",
            owner: { kind: "module", path: "src/new.ts" },
            placement: { kind: "start" },
            source: "export const added = 1;",
          },
        ],
        carried: 0,
        normalized: 2,
      },
      {
        label: "a module was removed",
        edit: () => ({ kind: "module.remove", path: "src/only.ts" }),
        carried: 0,
        normalized: 1,
      },
      {
        // As a page moved onto the starter's placeholder `/` replaces its module.
        label: "a module was removed and created again at its path",
        edit: (at) => [
          {
            kind: "declaration.remove",
            target: at(
              "src/b.tsx",
              (node) => node.kind === "ComponentDecl" && node.atoms[0] === "B",
            ),
          },
          {
            kind: "declaration.remove",
            target: at(
              "src/b.tsx",
              (node) => node.kind === "FuncDecl" && node.atoms[0] === "unused",
            ),
          },
          { kind: "module.remove", path: "src/b.tsx" },
          { kind: "module.create", path: "src/b.tsx" },
          {
            kind: "declaration.create",
            owner: { kind: "module", path: "src/b.tsx" },
            placement: { kind: "start" },
            source: "export const replaced = 1;",
          },
        ],
        carried: 0,
        normalized: 2,
      },
      {
        label: "another module's catalog record changed",
        edit: () => ({
          kind: "module.assembly.set",
          module: { kind: "module", path: "src/b.tsx" },
          record: assemblyRecordFixture(),
        }),
        carried: 0,
        normalized: 2,
      },
      {
        label: "the derivation policy changed",
        nodeBuiltinImports: "refused",
        carried: 0,
        normalized: 1,
      },
    ])("$label: warm equals cold", async (row) => {
      const { edit, carried, normalized } = row;
      const derive = async (
        made: Awaited<ReturnType<typeof fillAndEdit>>,
        tip?: ProjectDirectVerdictV1,
        nodeBuiltinImports: "admitted" | "refused" = row.nodeBuiltinImports ?? "admitted",
      ) =>
        deriveProjectOperationsV1(
          made.filled,
          made.accepted,
          { nodeBuiltinImports },
          (current) => Promise.resolve(projectTemplateFillNormalFormV1(made.changed, current)),
          tip,
        );
      const made = await fillAndEdit(pages, (at) => [tipEdit(at)]);
      const tip = (await derive(made, undefined, "admitted")).direct!;
      expect([...tip.direct.keys()]).toEqual(["src/a.tsx"]);
      const final = await fillAndEdit(pages, (at) => [
        tipEdit(at),
        ...(edit === undefined ? [] : [edit(at)].flat()),
      ]);
      const warm = await counted(() => derive(final, tip));
      expect(warm.counts.get("nf.direct-modules.carried")).toBe(carried || undefined);
      expect(warm.counts.get("nf.normalize-project.modules")).toBe(normalized || undefined);
      // A normalization of no module judges no placement: the kept check does.
      expect(warm.counts.get("nf.kept-check.placement-skipped")).toBe(
        normalized === 0 ? undefined : 1,
      );
      const cold = await derive(final);
      const summary = (result: typeof cold) => ({
        files: result.value?.files.map((file) => [file.path, file.nf.id, file.imports]),
        skippedChecks: result.skippedChecks,
        direct: [...(result.direct?.direct ?? [])],
      });
      expect(summary(warm.value)).toEqual(summary(cold));
      // Under the NF parity assert (on in every lane) the warm derivation's kept NF is also
      // compared with cold normalization of the whole written project.
      expect(process.env["KARST_NF_PARITY"]).toBe("assert");
      await expectColdNf(
        final.sources,
        final.changed,
        (await derive(final, tip)).value,
        catalogRecordsOfFilesV1(final.filled.outcome.files, NO_CATALOG_RECORDS_V1),
      );
    });
  });

  it("a direct batch with no direct module is kept without normalization", async () => {
    // A move among siblings is checked; beside the trusted fill the batch is `direct`.
    const home = {
      path: "src/Home.tsx",
      source:
        "export function Home() {\n  return (\n    <div>\n      <h1>A</h1>\n      <p>B</p>\n    </div>\n  );\n}\n",
    };
    const { filled, accepted, sources, changed } = await fillAndEdit([home], (at) => [
      {
        kind: "jsx.move",
        target: at(home.path, element("p")),
        parent: at(home.path, element("div")),
        placement: { kind: "first" },
      },
    ]);
    expect(filled.outcome.verification).toBe("direct");
    expect(filled.outcome.directPaths).toEqual([]);
    const derive = () =>
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
        Promise.resolve(projectTemplateFillNormalFormV1(changed, current)),
      );
    const { value, counts } = await counted(derive);
    expect(counts.get("nf.normalize-project.modules")).toBeUndefined();
    expect(counts.get("nf.kept-modules.kept")).toBe(2);
    expect(value.skippedChecks.normalization).toEqual(["src/Home.tsx", "src/filled.ts"]);
    // The parity assert (on in every lane) normalizes the kept batch cold.
    await expectColdNf(sources, changed, (await derive()).value);
  });

  it("a kept module and a direct module that import each other", async () => {
    // `declaration.remove` (checked) rewrites `k.ts`, whose manifest the executor derives against
    // its own `d.tsx`; only `d.tsx` takes a caller expression, so `k.ts` is kept and `d.tsx`
    // normalized.
    const d = {
      path: "src/d.tsx",
      source:
        'import { shout } from "./k";\nexport function label() {\n  return "hi";\n}\n' +
        "export function D() {\n  return (\n    <div>\n      <p>Hi</p>\n      {shout()}\n    </div>\n  );\n}\n",
    };
    const k = {
      path: "src/k.ts",
      source:
        'import { label } from "./d";\nexport function shout() {\n  return label().toUpperCase();\n}\n' +
        "export function unused() {\n  return 1;\n}\n",
    };
    const { filled, accepted, sources, changed } = await fillAndEdit([d, k], (at) => [
      {
        kind: "declaration.remove",
        target: at(k.path, (node) => node.kind === "FuncDecl" && node.atoms[0] === "unused"),
      },
      {
        kind: "jsx.property.set",
        target: at(d.path, element("p")),
        name: "title",
        valueExpression: '"Bye"',
      },
    ]);
    expect(changed.map((file) => file.path).sort()).toEqual([d.path, "src/filled.ts", k.path]);
    expect(filled.outcome.directPaths).toEqual([d.path]);
    const derive = () =>
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
        Promise.resolve(projectTemplateFillNormalFormV1(changed, current)),
      );
    const { value, counts } = await counted(derive);
    expect(counts.get("nf.normalize-project.modules")).toBe(1);
    expect(counts.get("nf.kept-modules.kept")).toBe(2);
    expect(value.skippedChecks.normalization).toEqual(["src/filled.ts", k.path]);
    await expectColdNf(sources, changed, (await derive()).value);
  });

  it.each([
    {
      label: "a module no member lives in",
      edited: "src/side.tsx",
      tag: "i",
      direct: ["src/side.tsx"],
    },
    {
      // The previous member's comments may land in the new member's module: it is direct too.
      label: "the previous member's module",
      edited: "src/owned.tsx",
      tag: "b",
      direct: ["src/new.tsx", "src/owned.tsx"],
    },
  ])(
    "a trusted instance update beside caller text in $label normalizes only the direct modules",
    async ({ edited, tag, direct }) => {
      const pages = [
        {
          path: "src/owned.tsx",
          source:
            "export function Root() {\n  return <p />;\n}\n" +
            "export function Other() {\n  return <b />;\n}\n",
        },
        { path: "src/new.tsx", source: "export function Existing() {\n  return <div />;\n}\n" },
        { path: "src/side.tsx", source: "export function Side() {\n  return <i />;\n}\n" },
      ];
      const trusted = async (path: string, source: string) =>
        issueTrustedNfOperandV1([
          (await normalizeProjectSourcesForDerive([{ path, source }], {
            catalogRecords: NO_CATALOG_RECORDS_V1,
          }))!.files[0]!.nf.children[0]!,
        ]);
      const root = await trusted(
        "src/owned.tsx",
        "export function Root() {\n  return <h1 />;\n}\n",
      );
      const fresh = await trusted("src/new.tsx", "function Fresh() {\n  return <aside />;\n}\n");
      const member = { key: "root", use: 0 };
      const { filled, accepted, sources, changed } = await fillAndEdit(pages, (at) => [
        {
          kind: "jsx.property.set",
          target: at(edited, element(tag)),
          name: "title",
          valueExpression: '"caller"',
        },
        {
          kind: "instance.update",
          id: "i:example",
          previous: [
            {
              member,
              target: at(
                "src/owned.tsx",
                (node) => node.kind === "ComponentDecl" && node.atoms[0] === "Root",
              ),
            },
          ],
          next: [
            { member, source: root },
            {
              member: { key: "fresh", use: 0 },
              source: fresh,
              owner: { kind: "module", path: "src/new.tsx" },
              placement: { kind: "start" },
            },
          ],
          nodePairs: [],
        },
      ]);
      expect(filled.outcome.verification).toBe("direct");
      expect([...filled.outcome.directPaths!].sort()).toEqual(direct);
      const all = changed.map((file) => file.path).sort();
      const derive = () =>
        deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
          Promise.resolve(projectTemplateFillNormalFormV1(changed, current)),
        );
      const { value, counts } = await counted(derive);
      expect(counts.get("nf.normalize-project.modules")).toBe(direct.length);
      expect(counts.get("nf.kept-modules.kept")).toBe(all.length - direct.length);
      expect(counts.get("nf.kept-modules.fallback")).toBeUndefined();
      expect(value.skippedChecks.normalization).toEqual(
        all.filter((path) => !direct.includes(path)),
      );
      await expectColdNf(sources, changed, (await derive()).value);
    },
  );

  it.each<Extract<NfOperationV1, { kind: "component.extract" }>["destination"]>([
    { kind: "new-module", path: "src/Note.tsx" },
    {
      kind: "existing-module",
      module: { kind: "module", path: "src/Side.tsx" },
      placement: { kind: "start" },
    },
  ])("a direct component.extract normalizes every module it wrote: $kind", async (destination) => {
    // A refactor is its batch's only operation: no fill beside it, and every module it writes
    // takes its own flags, so a written prop type makes them all direct.
    const home = {
      path: "src/Home.tsx",
      source:
        "export function Home(props: { name: string }) {\n" +
        "  return (\n    <div>\n      <span>Hello {props.name}</span>\n    </div>\n  );\n}\n",
    };
    const side = { path: "src/Side.tsx", source: "export function Side() {\n  return <i />;\n}\n" };
    // The client entry selects `App`, whichever component the extract adds.
    const app = {
      path: "src/app.tsx",
      source:
        'import { Home } from "./Home";\nexport default function App() {\n  return <Home name="x" />;\n}\n',
    };
    const into = destination.kind === "new-module" ? destination.path : destination.module.path;
    const { filled, accepted, changed } = await fillAndEdit(
      [app, home, side],
      (at) => [
        {
          kind: "component.extract",
          target: at(home.path, element("span")),
          name: "Note",
          destination,
          types: { name: "string" },
        },
      ],
      false,
    );
    expect(filled.outcome.verification).toBe("direct");
    expect(changed.map((file) => file.path).sort()).toEqual([home.path, into].sort());
    expect([...filled.outcome.directPaths!].sort()).toEqual([home.path, into].sort());
    const { value, counts } = await counted(() =>
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, (current) =>
        Promise.resolve(projectTemplateFillNormalFormV1(changed, current)),
      ),
    );
    // No executor NF is kept: derivation normalizes every changed module cold.
    expect(value.value).toBeUndefined();
    expect(counts.get("nf.kept-modules.kept")).toBeUndefined();
    expect(counts.get("nf.kept-modules.fallback")).toBeUndefined();
    expect(value.skippedChecks.normalization).toEqual([]);
  });
});

it.each([
  {
    label: "only type imports from the project",
    imports: 'import type { Row } from "./types";',
    skips: false,
  },
  {
    label: "a project side-effect import",
    imports: 'import "./types"; import type { Row } from "some-package";',
    skips: false,
  },
  {
    label: "only CSS and package imports",
    imports: 'import "./view.css"; import type { Row } from "some-package";',
    skips: true,
  },
])("a new module with $label skips its module check: $skips", async ({ imports, skips }) => {
  const files = [
    { path: "src/types.ts", source: "export interface Row { title: string; }" },
    {
      path: "src/view.ts",
      source: `${imports} export function title(row: Row) { return row.title; }`,
    },
  ];
  const options = { authorImportableMembership: new Map([["some-package", new Set(["Row"])]]) };
  const normalized = await normalizeProjectSourcesForDerive(files, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...options,
  });
  const file = normalized.files.find((file) => file.path === "src/view.ts")!;
  const source = files[1]!.source;
  expect(file.imports).toEqual([]);
  const fill: Extract<
    Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
    { kind: "applied" }
  > = {
    kind: "applied",
    files,
    covered: true,
    unqualified: false,
    libraryPaths: files.map((file) => file.path),
    templates: [],
    modules: [],
    change: {
      kind: "source-change",
      version: 1,
      changes: [
        {
          operation: "create-source-unit",
          path: file.path,
          source: new TextEncoder().encode(source),
        },
      ],
    },
    outcome: {
      kind: "applied",
      verification: "trusted",
      files: normalized.files,
      changed: [{ path: file.path, created: true, file, text: source }],
      operations: [],
      aliases: {},
    },
  };
  await deriveProjectOperationsV1(
    fill,
    { ...normalized, files: normalized.files.filter((row) => row !== file) },
    { nodeBuiltinImports: "admitted", ...options },
    async (current) => {
      expect(projectTemplateCanSkipModuleCheckV1(file.path, source, current)).toBe(skips);
    },
  );
});

it("does not normalize the accepted basis through a fill's explicit derivation", async () => {
  const filled = await filledNodeModule("node:path");
  await deriveProjectOperationsV1(
    filled,
    EMPTY,
    { nodeBuiltinImports: "admitted" },
    async (current) => {
      const unrelated = [{ path: "src/Basis.ts", source: "export function basis() { return 1; }" }];
      const basis = await normalizeProjectSourcesForDerive(unrelated, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      expect(basis.files[0]!.path).toBe("src/Basis.ts");
      expect(projectTemplateFillNormalFormV1(filled.files, current)?.files[0]).toBe(
        filled.outcome.files[0],
      );
    },
  );
});

it("requires trusted operations before skipping covered-source normalization", async () => {
  const filled = await filledNodeModule("node:path");
  await expect(
    deriveProjectOperationsV1(
      { ...filled, outcome: { ...filled.outcome, verification: "direct" } },
      EMPTY,
      { nodeBuiltinImports: "admitted" },
      async () => {},
    ),
  ).rejects.toThrow("require trusted NF operations");
});

it("keeps the gate's accepted NF for unchanged files and admits an export name another file holds", async () => {
  // The filled `src/NodePath.ts` exports `separator` too; `src/User.ts` imports the accepted one.
  const acceptedSources = [
    { path: "src/Accepted.ts", source: "export function separator() { return 1; }" },
    {
      path: "src/User.ts",
      source:
        'import { separator } from "./Accepted";\nexport function user() { return separator(); }',
    },
  ];
  const accepted = await normalizeProjectSourcesForDerive(acceptedSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const filled = await filledNodeModule("node:path");
  await deriveProjectOperationsV1(
    { ...filled, files: [...filled.files, ...acceptedSources] },
    accepted,
    { nodeBuiltinImports: "admitted" },
    async (current) => {
      const files = current!.norm.files;
      expect(files.map((file) => file.path)).toEqual([
        "src/Accepted.ts",
        "src/User.ts",
        "src/NodePath.ts",
      ]);
      expect(files.find((file) => file.path === "src/Accepted.ts")).toBe(accepted.files[0]);
      // In the filled project the accepted importer still binds the file it names.
      expect(
        files
          .find((file) => file.path === "src/User.ts")!
          .imports.map(({ imported, specifier }) => [imported, specifier]),
      ).toEqual([["separator", "./Accepted.ts"]]);
      expect(
        resolvedBindingsV1(
          { files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })) },
          "src/User.ts",
          "separator",
        ),
      ).toEqual(["src/Accepted.ts#separator"]);
    },
  );
  const unchanged = await normalizeProjectSourcesForDerive(
    [{ path: "src/Untouched.ts", source: "export function untouched() { return 1; }" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  await deriveProjectOperationsV1(
    {
      ...filled,
      files: [
        ...filled.files,
        { path: "src/Untouched.ts", source: "export function untouched() { return 1; }" },
      ],
    },
    unchanged,
    { nodeBuiltinImports: "admitted" },
    async (current) => {
      expect(current!.norm.files.find((file) => file.path === "src/Untouched.ts")).toBe(
        unchanged.files[0],
      );
    },
  );
});

it("codes broken project imports and checks capability membership under gate policy", async () => {
  const filled = await filledNodeModule("node:path");
  for (const binding of [
    { specifier: "./missing", imported: "Missing", local: "Missing" },
    { specifier: "karst/db", imported: "missing", local: "missing" },
  ]) {
    const file = { ...filled.outcome.files[0]!, imports: [binding] };
    await expect(
      deriveProjectOperationsV1(
        {
          ...filled,
          outcome: {
            ...filled.outcome,
            files: [file],
            changed: [{ ...filled.outcome.changed[0]!, file }],
          },
        },
        EMPTY,
        { nodeBuiltinImports: "admitted" },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IMPORT", repair: { id: "fix-import" } });
  }
});

it("preserves distinct type/value namespaces and validates type imports against the named module's exports", async () => {
  const shared = await normalizeProjectSourcesForDerive(
    [{ path: "src/Shared.ts", source: "export interface A { n: number; } export const A = 1;" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => validateNormalizedProjectV1(shared.files, {})).not.toThrow();
  const original = await normalizeProjectSourcesForDerive(
    [
      { path: "src/types.ts", source: "export type A = number;" },
      { path: "src/main.ts", source: 'import type { A } from "./types"; export type B = A;' },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const main = original.files.find((file) => file.path === "src/main.ts")!;
  // A type-only import may name a value of its module (`typeof A`); whether `A` then serves as a
  // type is the installed checker's verdict (`declared-type-query-verdict.test.ts`).
  const value = await normalizeProjectSourcesForDerive(
    [{ path: "src/types.ts", source: "export const A = 1;" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => validateNormalizedProjectV1([value.files[0]!, main], {})).not.toThrow();
  const absent = await normalizeProjectSourcesForDerive(
    [{ path: "src/types.ts", source: "export const Other = 1;" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  expect(() => validateNormalizedProjectV1([absent.files[0]!, main], {})).toThrowError(
    expect.objectContaining({
      code: "KST_UNRESOLVED_IMPORT",
      repair: expect.objectContaining({ id: "fix-import" }),
    }),
  );
});

it("codes a missing project dynamic import without reparsing the changed source", async () => {
  const basis = await normalizeProjectSourcesForDerive(
    [{ path: "src/main.ts", source: "export function f() { return 1; }" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: basis.files,
    operations: [
      {
        kind: "declaration.create",
        owner: { kind: "module", path: "src/main.ts" },
        placement: { kind: "start" },
        source: 'export async function load() { return import("./missing"); }',
      },
    ],
  });
  expect(outcome.kind).toBe("applied");
  if (outcome.kind !== "applied") return;
  expect(() => validateNormalizedProjectV1(outcome.files, {})).toThrowError(
    expect.objectContaining({ code: "KST_UNRESOLVED_IMPORT" }),
  );
});

it("rechecks a retained re-export when its declaring module changes", async () => {
  const before = await normalizeProjectSourcesForDerive(
    [
      { path: "src/dep.ts", source: "export const value = 1;" },
      { path: "src/barrel.ts", source: 'export { value } from "./dep";' },
      { path: "src/unrelated.ts", source: "export const unrelated = 2;" },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const changed = await normalizeProjectSourcesForDerive(
    [{ path: "src/dep.ts", source: "export const other = 1;" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const files = before.files.map((file) => (file.path === "src/dep.ts" ? changed.files[0]! : file));
  const refusal = {
    code: "KST_UNRESOLVED_IMPORT",
    repair: expect.objectContaining({
      id: "fix-import",
      params: expect.objectContaining({
        name: "value",
        candidates: ["other"],
        candidateFile: "src/barrel.ts",
      }),
    }),
  };
  expect(() => validateNormalizedProjectV1(files, {})).toThrowError(
    expect.objectContaining(refusal),
  );
  await expect(
    normalizeProjectSourcesForDerive(
      [
        { path: "src/dep.ts", source: "export const other = 1;" },
        { path: "src/barrel.ts", source: 'export { value } from "./dep";' },
        { path: "src/unrelated.ts", source: "export const unrelated = 2;" },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    ),
  ).rejects.toMatchObject(refusal);
});

it("refuses a retained dynamic import when its target becomes a re-exporting barrel", async () => {
  const before = await normalizeProjectSourcesForDerive(
    [
      { path: "src/dep.ts", source: "export const value = 1;" },
      { path: "src/barrel.ts", source: "export const local = 1;" },
      {
        path: "src/main.ts",
        source: 'export async function load() { return import("./barrel"); }',
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const changed = await normalizeProjectSourcesForDerive(
    [
      { path: "src/dep.ts", source: "export const value = 1;" },
      { path: "src/barrel.ts", source: 'export { value } from "./dep";' },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const files = before.files.map((file) =>
    file.path === "src/barrel.ts" ? changed.files.find((row) => row.path === file.path)! : file,
  );
  expect(() => validateNormalizedProjectV1(files, {})).toThrowError(
    expect.objectContaining({ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" }),
  );
  await expect(
    normalizeProjectSourcesForDerive(
      [
        { path: "src/dep.ts", source: "export const value = 1;" },
        { path: "src/barrel.ts", source: 'export { value } from "./dep";' },
        {
          path: "src/main.ts",
          source: 'export async function load() { return import("./barrel"); }',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    ),
  ).rejects.toMatchObject({ code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED" });
});

it("admits ordinary Drizzle query operators in a mixed server-query file", async () => {
  const source =
    'import { eq } from "drizzle-orm"; export function query() { "use server"; return eq(1, 1); }';
  const normalized = await normalizeProjectSourcesForDerive([{ path: "src/query.ts", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  expect(() => validateNormalizedProjectV1(normalized.files, {})).not.toThrow();
});

describe("source and retained project obligation parity", () => {
  it("refuses duplicate value import locals in both admission paths", async () => {
    const sources = [
      { path: "src/a.ts", source: "export const a = 1;" },
      { path: "src/b.ts", source: "export const b = 2;" },
      {
        path: "src/main.ts",
        source:
          'import { a as x } from "./a"; import { b as y } from "./b"; export function sum() { return x + y; }',
      },
    ];
    const before = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(() => validateNormalizedProjectV1(before.files, {})).not.toThrow();
    const changed = before.files.map((file) =>
      file.path !== "src/main.ts"
        ? file
        : {
            ...file,
            imports: file.imports.map((binding) => ({ ...binding, local: "x" })),
          },
    );
    const refusal = {
      code: "KST_DUPLICATE_IMPORT_LOCAL",
      repair: expect.objectContaining({
        id: "resolve-import-collision",
        params: expect.objectContaining({ name: "x" }),
      }),
    };
    expect(() => validateNormalizedProjectV1(changed, {})).toThrowError(
      expect.objectContaining(refusal),
    );
    await expect(
      normalizeProjectSourcesForDerive(
        sources.map((file) =>
          file.path !== "src/main.ts"
            ? file
            : {
                ...file,
                source: file.source.replace("b as y", "b as x").replace("x + y", "x + x"),
              },
        ),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject(refusal);
  });

  it("checks type-only barrel mode before issuing routed NF, then preserves that accepted route", async () => {
    const sources = [
      { path: "src/dep.ts", source: "export function value() { return 1; }" },
      { path: "src/barrel.ts", source: 'export { value } from "./dep";' },
      {
        path: "src/main.ts",
        source: 'import { value } from "./barrel"; export function run() { return value(); }',
      },
    ];
    const before = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const main = before.files.find((file) => file.path === "src/main.ts")!;
    expect(main.imports).toEqual([{ specifier: "./dep.ts", imported: "value", local: "value" }]);
    // The import node keeps its authored target, the barrel; the manifest routes to the declaring module.
    expect(main.nf.children[0]!.atoms.slice(0, 2)).toEqual(["project", "src/barrel.ts"]);
    // Covered fills insert declarations, JSX and routes; they cannot edit this accepted
    // re-export row. The binding manifest has already resolved to the declaring module.
    expect(() => validateNormalizedProjectV1(before.files, {})).not.toThrow();
    expect(main.imports[0]!.specifier).toBe("./dep.ts");
    await expect(
      normalizeProjectSourcesForDerive(
        sources.map((file) =>
          file.path !== "src/barrel.ts"
            ? file
            : {
                ...file,
                source: 'export { type value } from "./dep";',
              },
        ),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IMPORT",
      repair: {
        id: "fix-import",
        params: { name: "value", candidates: [], candidateFile: "src/main.ts" },
      },
    });
  });

  it.each([
    { specifier: "../../outside.css", source: "export function f() { return 1; }" },
    { specifier: "./App.css", source: '"use server"; export function f() { return 1; }' },
  ])("refuses $specifier CSS on the source path", async ({ specifier, source }) => {
    await expect(
      normalizeProjectSourcesForDerive(
        [
          {
            path: "src/main.ts",
            source: source.startsWith('"use server";')
              ? source.replace(
                  '"use server";',
                  `"use server";\nimport ${JSON.stringify(specifier)};`,
                )
              : `import ${JSON.stringify(specifier)};\n${source}`,
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({
      code: "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
      repair: expect.objectContaining({
        id: "remove-import",
        params: expect.objectContaining({ specifier }),
      }),
    });
  });

  it("refuses a retained CSS import node in a server module under the same tier rule", async () => {
    const before = await normalizeProjectSourcesForDerive(
      [{ path: "src/main.ts", source: '"use server"; export function f() { return 1; }' }],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const file = before.files[0]!;
    const nf = assignIdsSync({
      ...file.nf,
      children: [...file.nf.children, SideEffectImport.build(["project", "src/App.css"], [])],
    });
    expect(() => validateNormalizedProjectV1([{ ...file, nf }], {})).toThrowError(
      expect.objectContaining({
        code: "KST_SIDE_EFFECT_IMPORT_UNSUPPORTED",
        repair: expect.objectContaining({
          id: "remove-import",
          params: expect.objectContaining({ specifier: "./App.css" }),
        }),
      }),
    );
  });

  it("checks installed namespace type members under the same policy", async () => {
    const sources = [
      {
        path: "src/main.ts",
        source:
          'import type * as Types from "some-package"; export function f(value: typeof Types.Row) { return value; }',
      },
    ];
    const allowed = {
      admitsVehicleSpecifier: () => true,
      authorImportableMembership: new Map([["some-package", new Set(["Row"])]]),
    };
    const before = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      ...allowed,
    });
    expect(() => validateNormalizedProjectV1(before.files, allowed)).not.toThrow();
    const refused = {
      ...allowed,
      authorImportableMembership: new Map([["some-package", new Set(["Other"])]]),
    };
    const diagnostic = {
      code: "KST_UNRESOLVED_IMPORT",
      repair: expect.objectContaining({
        id: "fix-import",
        params: expect.objectContaining({ name: "Row", candidates: ["Other"] }),
      }),
    };
    expect(() => validateNormalizedProjectV1(before.files, refused)).toThrowError(
      expect.objectContaining(diagnostic),
    );
    await expect(
      normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1, ...refused }),
    ).rejects.toMatchObject(diagnostic);
  });

  it("refuses duplicate module value declarations with the source ingress check", async () => {
    const source = "const n = 1; export function read() { return n; }";
    const before = await normalizeProjectSourcesForDerive([{ path: "src/main.ts", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const file = before.files[0]!;
    const nf = assignIdsSync({ ...file.nf, children: [file.nf.children[0]!, ...file.nf.children] });
    const diagnostic = {
      code: "KST_DUPLICATE_DECLARATION",
      repair: expect.objectContaining({
        id: "rename-declaration",
        params: expect.objectContaining({ name: "n", candidateFile: "src/main.ts" }),
      }),
    };
    expect(() => validateNormalizedProjectV1([{ ...file, nf }], {})).toThrowError(
      expect.objectContaining(diagnostic),
    );
    await expect(
      normalizeProjectSourcesForDerive(
        [{ path: "src/main.ts", source: `const n = 1; ${source}` }],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({
      code: "KST_DUPLICATE_DECLARATION",
      repair: { id: "rename-declaration", params: { name: "n" } },
    });
  });

  it("refuses duplicate type locals in both admission paths", async () => {
    const sources = [
      { path: "src/types.ts", source: "export type A = number; export type B = string;" },
      {
        path: "src/main.ts",
        source:
          'import type { A as X, B as Y } from "./types"; export function f(x: X, y: Y) { return x; }',
      },
    ];
    const before = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const changed = before.files.map((file) =>
      file.path !== "src/main.ts"
        ? file
        : {
            ...file,
            nf: assignIdsSync({
              ...file.nf,
              children: file.nf.children.map((node) =>
                node.kind !== "ImportDecl"
                  ? node
                  : {
                      ...node,
                      atoms: node.atoms.map((atom) => (atom === "Y" ? "X" : atom)),
                    },
              ),
            }),
          },
    );
    const diagnostic = {
      code: "KST_DUPLICATE_IMPORT_LOCAL",
      repair: expect.objectContaining({
        id: "resolve-import-collision",
        params: expect.objectContaining({ name: "X" }),
      }),
    };
    expect(() => validateNormalizedProjectV1(changed, {})).toThrowError(
      expect.objectContaining(diagnostic),
    );
    await expect(
      normalizeProjectSourcesForDerive(
        sources.map((file) =>
          file.path !== "src/main.ts"
            ? file
            : {
                ...file,
                source: file.source.replace("B as Y", "B as X"),
              },
        ),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject(diagnostic);
  });

  it("admits duplicate exported types on both paths; each type import names its file", async () => {
    const first = await normalizeProjectSourcesForDerive(
      [{ path: "src/a.ts", source: "export type Row = number;" }],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const second = await normalizeProjectSourcesForDerive(
      [{ path: "src/b.ts", source: "export interface Row { n: number; }" }],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const sources = [
      { path: "src/a.ts", source: "export type Row = number;" },
      { path: "src/b.ts", source: "export interface Row { n: number; }" },
      {
        path: "src/useA.ts",
        source: 'import type { Row } from "./a";\nexport function a(row: Row): Row { return row; }',
      },
      {
        path: "src/useB.ts",
        source:
          'import type { Row } from "./b";\nexport function b(row: Row): number { return row.n; }',
      },
    ];
    const source = await normalizeProjectSourcesForDerive(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(source.files.slice(0, 2).map((file) => file.nf.id)).toEqual([
      first.files[0]!.nf.id,
      second.files[0]!.nf.id,
    ]);
    const typeImports = (path: string) =>
      moduleStatements(source.files.find((file) => file.path === path)!.nf)
        .filter((node) => node.kind === "ImportDecl")
        .map((node) => node.atoms);
    expect(typeImports("src/useA.ts")).toEqual([
      ["project", "src/a.ts", "type-only", "type", "Row", "Row"],
    ]);
    expect(typeImports("src/useB.ts")).toEqual([
      ["project", "src/b.ts", "type-only", "type", "Row", "Row"],
    ]);
    validateNormalizedProjectV1(source.files, {});
    // `src/b.ts` stops exporting `Row`: its importer refuses on both paths, though `src/a.ts` still exports the name.
    const withoutB = { path: "src/b.ts", source: "export interface Other { n: number; }" };
    const diagnostic = { code: "KST_UNRESOLVED_IMPORT" };
    await expect(
      normalizeProjectSourcesForDerive(
        sources.map((file) => (file.path === "src/b.ts" ? withoutB : file)),
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject(diagnostic);
    const retained = (
      await normalizeProjectSourcesForDerive([withoutB], { catalogRecords: NO_CATALOG_RECORDS_V1 })
    ).files[0]!;
    expect(() =>
      validateNormalizedProjectV1(
        source.files.map((file) => (file.path === "src/b.ts" ? retained : file)),
        {},
      ),
    ).toThrowError(expect.objectContaining(diagnostic));
  });

  it("checks snapshot tag shadows while accepting local component definitions", async () => {
    const source =
      'function Card(props: { label: string }) { return <b>{props.label}</b>; } export function Page() { return <Card label="hi" />; }';
    const before = await normalizeProjectSourcesForDerive([{ path: "src/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    expect(() => validateNormalizedProjectV1(before.files, {})).not.toThrow();
    const shadow = await normalizeProjectSourcesForDerive(
      [{ path: "src/shadow.ts", source: "const Card = 1;" }],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const file = before.files[0]!;
    const nf = assignIdsSync({
      ...file.nf,
      children: file.nf.children.map((node) =>
        node.kind === "ComponentDecl" && node.atoms[0] === "Card"
          ? shadow.files[0]!.nf.children[0]!
          : node,
      ),
    });
    expect(() => validateNormalizedProjectV1([{ ...file, nf }], {})).toThrowError(
      expect.objectContaining({ code: "KST_GENERATED_NAME_COLLISION" }),
    );
    await expect(
      normalizeProjectSourcesForDerive(
        [
          {
            path: "src/main.tsx",
            source: 'const Card = 1; export function Page() { return <Card label="hi" />; }',
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      ),
    ).rejects.toMatchObject({ code: "KST_GENERATED_NAME_COLLISION" });
  });
});

it.each(["node:path", "path"])(
  "shares static builtin policy in standalone retained validation for %s",
  async (specifier) => {
    const filled = await filledNodeModule(specifier);
    const admitted = {
      nodeBuiltinImports: "admitted" as const,
      admitsServerTierSpecifier: () => true,
    };
    expect(() => validateNormalizedProjectV1(filled.outcome.files, admitted)).not.toThrow();
    const refused = { ...admitted, nodeBuiltinImports: "refused" as const };
    const diagnostic = {
      code: "KST_NODE_BUILTIN_IMPORT",
      repair: expect.objectContaining({
        id: "replace-node-builtin-import",
        params: expect.objectContaining({ specifier, candidateFile: "src/NodePath.ts" }),
      }),
    };
    expect(() => validateNormalizedProjectV1(filled.outcome.files, refused)).toThrowError(
      expect.objectContaining(diagnostic),
    );
    await expect(
      normalizeProjectModules(filled.files, { catalogRecords: NO_CATALOG_RECORDS_V1, ...refused }),
    ).rejects.toMatchObject(diagnostic);
  },
);

it("attributes a retained static-module refusal to its candidate file", async () => {
  const basis = await normalizeProjectSourcesForDerive(
    [{ path: "src/main.ts", source: "export function f() { return 1; }" }],
    { catalogRecords: NO_CATALOG_RECORDS_V1 },
  );
  const file = basis.files[0]!;
  const nf = assignIdsSync({
    ...file.nf,
    children: [SideEffectImport.build(["unresolved", "src/missing"], []), ...file.nf.children],
  });
  expect(() => validateNormalizedProjectV1([{ ...file, nf }], {})).toThrowError(
    expect.objectContaining({
      code: "KST_UNRESOLVED_IMPORT",
      repair: expect.objectContaining({
        params: expect.objectContaining({ candidateFile: "src/main.ts" }),
      }),
    }),
  );
});

it("shares literal dynamic builtin policy in retained validation", async () => {
  const sources = [
    {
      path: "src/main.ts",
      source: 'export async function load() { "use server"; return import("node:path"); }',
    },
  ];
  const admitted = {
    nodeBuiltinImports: "admitted" as const,
    admitsServerTierSpecifier: () => true,
  };
  const before = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    ...admitted,
  });
  expect(() => validateNormalizedProjectV1(before.files, admitted)).not.toThrow();
  const refused = { ...admitted, nodeBuiltinImports: "refused" as const };
  const diagnostic = {
    code: "KST_NODE_BUILTIN_IMPORT",
    repair: expect.objectContaining({
      id: "replace-node-builtin-import",
      params: expect.objectContaining({ specifier: "node:path", candidateFile: "src/main.ts" }),
    }),
  };
  expect(() => validateNormalizedProjectV1(before.files, refused)).toThrowError(
    expect.objectContaining(diagnostic),
  );
  await expect(
    normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1, ...refused }),
  ).rejects.toMatchObject(diagnostic);
});

/**
 * A covered fill's NF skips normalization, so validation compares its data declaration kinds with
 * the classification pass. Each fill here was normalized against a
 * basis that differs from the accepted one, the way a stale or wrong trusted operation would write it.
 */
describe("covered fills check data declaration kinds", () => {
  const MAIN =
    'import { query } from "@solidjs/router";\nimport { getTodos } from "./api";\nexport const todos = query(getTodos, "todos");\n';
  const SERVER_API =
    '"use server";\nexport async function getTodos(): Promise<string[]> { return []; }\n';
  const CLIENT_API = "export async function getTodos(): Promise<string[]> { return []; }\n";

  async function fillOf(basis: readonly { path: string; source: string }[], path: string) {
    const norm = await normalizeProjectSourcesForDerive(basis, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const file = norm.files.find((row) => row.path === path)!;
    const text = basis.find((row) => row.path === path)!.source;
    const filled: Extract<
      Awaited<ReturnType<ProjectOperationsServiceV1["execute"]>>,
      { kind: "applied" }
    > = {
      kind: "applied",
      files: [...basis],
      covered: true,
      unqualified: false,
      libraryPaths: basis.map((file) => file.path),
      templates: [],
      modules: [],
      change: {
        kind: "source-change",
        version: 1,
        changes: [
          { operation: "create-source-unit", path, source: new TextEncoder().encode(text) },
        ],
      },
      outcome: {
        kind: "applied",
        verification: "trusted",
        files: norm.files,
        changed: [{ path, created: false, file, text }],
        operations: [],
        aliases: {},
      },
    };
    return { filled, kind: moduleStatements(file.nf).at(-1)!.kind };
  }

  it("refuses a RouterClientQueryDecl over a server source (KST_UNSUPPORTED_SOURCE_FORM)", async () => {
    const accepted = await normalizeProjectSourcesForDerive(
      [
        { path: "src/api.ts", source: SERVER_API },
        { path: "src/main.ts", source: MAIN },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const { filled, kind } = await fillOf(
      [
        { path: "src/api.ts", source: CLIENT_API },
        { path: "src/main.ts", source: MAIN },
      ],
      "src/main.ts",
    );
    expect(kind).toBe("RouterClientQueryDecl");
    let entered = false;
    await expect(
      deriveProjectOperationsV1(filled, accepted, { nodeBuiltinImports: "admitted" }, async () => {
        entered = true;
      }),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(
        "todos is RouterClientQueryDecl, classification writes RouterServerQueryDecl",
      ),
    });
    expect(entered).toBe(false);
  });

  it("refuses an ordinary VarDecl(Call(query...)) the pass classifies (KST_UNSUPPORTED_SOURCE_FORM)", async () => {
    // In the fill's basis `q` is not Router query, so `q(getTodos, ...)` stays an ordinary call.
    const main =
      'import { q } from "./alias";\nimport { getTodos } from "./api";\nexport const todos = q(getTodos, "todos");\n';
    const accepted = await normalizeProjectSourcesForDerive(
      [
        {
          path: "src/alias.ts",
          source: 'import { query } from "@solidjs/router";\nexport const q = query;\n',
        },
        { path: "src/api.ts", source: SERVER_API },
        { path: "src/main.ts", source: main },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const { filled, kind } = await fillOf(
      [
        {
          path: "src/alias.ts",
          source:
            "export const q = (source: () => Promise<string[]>, key: string) => [source, key];\n",
        },
        { path: "src/api.ts", source: SERVER_API },
        { path: "src/main.ts", source: main },
      ],
      "src/main.ts",
    );
    expect(kind).toBe("VarDecl");
    await expect(
      deriveProjectOperationsV1(
        filled,
        accepted,
        { nodeBuiltinImports: "admitted" },
        async () => {},
      ),
    ).rejects.toMatchObject({
      code: "KST_UNSUPPORTED_SOURCE_FORM",
      message: expect.stringContaining(
        "todos is VarDecl, classification writes RouterServerQueryDecl",
      ),
    });
  });
});

it("retains catalog identity intent through unqualified preparation without skipping checks", async () => {
  const sources = [{ path: "src/main.ts", source: "export const value = 1;\n" }];
  const accepted = await normalizeProjectSourcesForDerive(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: accepted.files,
    operations: [],
  });
  if (outcome.kind !== "applied") throw new Error("empty batch refused");
  const catalogEvidence = issueCatalogSourceEvidenceV1({
    previous: sources,
    outcome,
    correspondence: { catalogPairs: [], catalogResets: { previous: [], next: [] } },
  });
  const filled = {
    ...(await filledNodeModule("node:path")),
    outcome,
    files: sources,
    covered: false,
    unqualified: true,
    catalogEvidence,
  };
  const result = await deriveProjectOperationsV1(
    filled,
    accepted,
    { nodeBuiltinImports: "admitted" },
    async (current) => {
      expect(current?.catalogEvidence).toBe(catalogEvidence);
      expect(projectTemplateFillNormalFormV1(sources, current)).toBeUndefined();
      expect(
        projectTemplateCanSkipModuleCheckV1(sources[0]!.path, sources[0]!.source, current),
      ).toBe(false);
    },
  );
  expect(result.skippedChecks).toEqual({ normalization: [], moduleTypeChecks: [] });
});
