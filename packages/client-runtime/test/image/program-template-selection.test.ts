// @vitest-environment jsdom
import {
  TEMPLATE_DEPENDENCIES,
  templateClientEcosystem,
  templateEcosystem,
  templateRouterOwner,
} from "./fixtures/installed-ecosystem";
/** Filled master-detail and shared-data templates through the program interpreter. */
import { readFileSync } from "node:fs";
import { relationshipLoader } from "./fixtures/relationship-options";
import { installCatalogDomShims } from "../../../catalog/test/solid-harness";
import { resolve } from "node:path";
import { revalidate } from "@solidjs/router";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import {
  fillTemplate,
  lowerTemplateExpressionSourceV1,
  placeFilledTemplate,
  prepareTemplate,
  type TemplateFillValue,
  type TemplateSpecializationLookup,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import type {
  ProgramClientImagePort,
  ProgramClientCrossHostCall,
} from "@karst/client-runtime/program-client-binding";
import { asReleaseImageId } from "@karst/atlas";
import type { AcceptedProjectRevisionSelectorV2 } from "../../../authoring/src/project-history-metadata";
import { serverInterpreterEnvironmentModulePath } from "../../../app-host/src/publication";
import * as button from "../../../catalog/src/solid/ui/button";
import * as comments from "../../../catalog/src/solid/composite/comments";
import * as createRecordForm from "../../../catalog/src/solid/composite/create-record-form";
import * as detailList from "../../../catalog/src/solid/composite/detail-list";
import * as recordDetailView from "../../../catalog/src/solid/composite/record-detail-view";
import * as recordValue from "../../../catalog/src/solid/composite/record-value";
import * as readableLabel from "../../../catalog/src/readable-label";
import * as inlineField from "../../../catalog/src/solid/composite/inline-field";
import * as actionMenu from "../../../catalog/src/solid/composite/action-menu";
import * as filterBar from "../../../catalog/src/solid/composite/filter-bar";
import * as dataTable from "../../../catalog/src/solid/composite/data-table";
import * as statistic from "../../../catalog/src/solid/composite/statistic";
import * as sheet from "../../../catalog/src/solid/ui/sheet";
import * as dialog from "../../../catalog/src/solid/ui/dialog";
import * as switchUi from "../../../catalog/src/solid/ui/switch";
import * as toast from "../../../catalog/src/solid/ui/toast";
import * as callout from "../../../catalog/src/solid/ui/callout";
import * as loadingState from "../../../catalog/src/solid/composite/loading-state";
import * as errorState from "../../../catalog/src/solid/composite/error-state";
import * as emptyState from "../../../catalog/src/solid/composite/empty-state";
import {
  libraryTemplateFillsV1,
  normalizeLibraryTemplateModuleV1,
} from "../../../project-service/src/library-templates";
import {
  assembleProgram,
  type ProgramAssemblyPorts,
} from "../../../project-service/src/program-assembly";
import { issueProgramClientSuccessor } from "../../../project-service/src/program-client-successor-issuer";
import { savedBasis } from "../../../project-service/test/helpers/program-basis-port";
import { installClientExecution } from "../../src/image/install";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../src/image/program-client-image";
import {
  PROGRAM_CLIENT_ECOSYSTEM_ID,
  PROGRAM_CLIENT_LIBRARY_ID,
} from "./fixtures/program-client-successor";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const MAIN = "karst-programs/selection/Main.tsx";
const IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
const SELECTOR: AcceptedProjectRevisionSelectorV2 = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
};
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  flush();
  document.body.replaceChildren();
});

const literal = (value: string): TemplateFillValue => ({ kind: "literal", value });
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });

const ROWS_FIXTURE = {
  path: "templates/rows.tsx",
  source: `import { hole } from "karst/templates";
export function Rows() {
  const action = (rowId: string) => <div data-id={rowId}>{hole<JSX.Element>("action")}</div>;
  return <section>{action("first")}{action("second")}{action("missing")}</section>;
}`,
};
const EMPTY_FIXTURE = {
  path: "templates/empty.tsx",
  source: `export function Empty() { return <p id="empty">Pick a project</p>; }`,
};

function filledSelection(open?: "beside" | "sheet" | "dialog", title?: string): string {
  const sources = ["selection", "open-record", "record-detail"].map((name) => ({
    path: `templates/${name}.tsx`,
    source: readFileSync(
      resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`),
      "utf8",
    ),
  }));
  // A minimal list owns rowId at the action site, as RecordList does. Keeping this fixture
  // synchronous isolates Selection's state and the detail's explicit server arguments.
  sources.push(ROWS_FIXTURE);
  const files = sources.map((file) => normalizeLibraryTemplateModuleV1(file.path, file.source));
  const table = (path: string, name: string) => {
    const prepared = prepareTemplate(
      files.find((file) => file.path === `templates/${path}.tsx`)!,
      name,
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return prepared.table;
  };
  const filled = fillTemplate(
    table("selection", "Selection"),
    {
      collection: literal("projects"),
      ...(open === undefined ? {} : { open: literal(open) }),
      ...(title === undefined ? {} : { title: literal(title) }),
      list: {
        kind: "child-template",
        table: table("rows", "Rows"),
        fills: {
          action: {
            kind: "child-template",
            table: table("open-record", "OpenRecordAction"),
            fills: { rowId: scope("rowId"), select: scope("select") },
          },
        },
      },
      detail: {
        kind: "child-template",
        table: table("record-detail", "RecordDetail"),
        fills: { collection: literal("projects"), id: scope("selectedId") },
      },
    },
    {
      program: null,
      instanceKey: "selection",
      name: "Main",
      modules: files,
      profile: "relaxed",
    },
  );
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  expect(filled.declarations.map((row) => row.slot)).toEqual(["list", "detail"]);
  const placed = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
  });
  if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
  return placed.changed.find((file) => file.path === MAIN)!.text;
}

type Table = Extract<TemplateFillValue, { kind: "child-template" }>["table"];

/** Shipped catalog templates plus inline fixtures, prepared as library templates. */
function libraryTables(
  names: readonly string[],
  fixtures: readonly { path: string; source: string }[],
) {
  const files = [
    ...names.map((name) => ({
      path: `templates/${name}.tsx`,
      source: readFileSync(
        resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`),
        "utf8",
      ),
    })),
    ...fixtures,
  ].map((file) => normalizeLibraryTemplateModuleV1(file.path, file.source));
  const table = (path: string, name: string): Table => {
    const prepared = prepareTemplate(
      files.find((file) => file.path === `templates/${path}.tsx`)!,
      name,
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return prepared.table;
  };
  const place = (
    root: Table,
    fills: Readonly<Record<string, TemplateFillValue>>,
    specialization?: TemplateSpecializationLookup,
  ): string => {
    const filled = fillTemplate(root, fills, {
      program: null,
      instanceKey: "glue",
      name: "Main",
      modules: files,
      profile: "relaxed",
      ...(specialization === undefined ? {} : { specialization }),
    });
    if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
    const placed = applyNfOperationsV1({
      catalogRecords: NO_CATALOG_RECORDS_V1,
      files: [],
      operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
    });
    if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
    return placed.changed.find((file) => file.path === MAIN)!.text;
  };
  return { table, place };
}

/** Selection whose detail is a Conditional over selectedId; negate swaps the empty text and the detail. */
function filledConditionalSelection(negate: boolean): string {
  const { table, place } = libraryTables(
    ["selection", "open-record", "record-detail", "conditional"],
    [ROWS_FIXTURE, EMPTY_FIXTURE],
  );
  const detail: TemplateFillValue = {
    kind: "child-template",
    table: table("record-detail", "RecordDetail"),
    fills: { collection: literal("projects"), id: scope("selectedId") },
  };
  const empty: TemplateFillValue = {
    kind: "child-template",
    table: table("empty", "Empty"),
    fills: {},
  };
  return place(table("selection", "Selection"), {
    collection: literal("projects"),
    list: {
      kind: "child-template",
      table: table("rows", "Rows"),
      fills: {
        action: {
          kind: "child-template",
          table: table("open-record", "OpenRecordAction"),
          fills: { rowId: scope("rowId"), select: scope("select") },
        },
      },
    },
    detail: {
      kind: "child-template",
      table: table("conditional", "Conditional"),
      fills: negate
        ? {
            when: scope("selectedId"),
            negate: { kind: "literal", value: true },
            content: empty,
            fallback: detail,
          }
        : { when: scope("selectedId"), content: detail },
    },
  });
}

/** Boundary around a content template whose server load the test settles. */
function filledBoundary(): string {
  const { table, place } = libraryTables(
    ["boundary"],
    [
      {
        path: "templates/load.tsx",
        source: `import { createMemo } from "solid-js";
export function Load() {
  const load = async () => {
    "use server";
    return "Loaded";
  };
  const text = createMemo(async () => await load());
  return <p id="loaded">{text()}</p>;
}`,
      },
    ],
  );
  return place(table("boundary", "Boundary"), {
    content: { kind: "child-template", table: table("load", "Load"), fills: {} },
  });
}

/** StateBoolean holding a ToggleControl and a Conditional whose `when` is the state's value. */
function filledToggle(initial: boolean | undefined): string {
  const { table, place } = libraryTables(
    ["state-boolean", "toggle-control", "conditional"],
    [EMPTY_FIXTURE],
  );
  return place(table("state-boolean", "StateBoolean"), {
    ...(initial === undefined ? {} : { initial: { kind: "literal", value: initial } }),
    content: {
      kind: "child-list",
      items: [
        {
          table: table("toggle-control", "ToggleControl"),
          fills: {
            value: scope("value"),
            setValue: scope("setValue"),
            label: literal("Show completed"),
          },
        },
        {
          table: table("conditional", "Conditional"),
          fills: {
            when: scope("value"),
            content: { kind: "child-template", table: table("empty", "Empty"), fills: {} },
          },
        },
      ],
    },
  });
}

/** A RecordDetail of project "first" whose one section is a FieldCondition between two fixed paragraphs. */
function filledFieldCondition(
  condition: Readonly<Record<string, TemplateFillValue>>,
  specialization?: TemplateSpecializationLookup,
): string {
  const { table, place } = libraryTables(
    ["record-detail", "field-condition"],
    [
      {
        path: "templates/detail-host.tsx",
        source: `import { hole } from "karst/templates";
export function DetailHost() {
  const selectedId: () => string | undefined = () => "first";
  return <main>{hole<JSX.Element>("detail")}</main>;
}`,
      },
      {
        path: "templates/shown.tsx",
        source: `export function Shown() { return <p id="shown">Shown</p>; }`,
      },
      {
        path: "templates/hidden.tsx",
        source: `export function Hidden() { return <p id="hidden">Hidden</p>; }`,
      },
    ],
  );
  return place(
    table("detail-host", "DetailHost"),
    {
      detail: {
        kind: "child-template",
        table: table("record-detail", "RecordDetail"),
        fills: {
          collection: literal("projects"),
          id: scope("selectedId"),
          sections: {
            kind: "child-list",
            items: [
              {
                table: table("field-condition", "FieldCondition"),
                fills: {
                  collection: literal("projects"),
                  record: scope("record"),
                  ...condition,
                  content: { kind: "child-template", table: table("shown", "Shown"), fills: {} },
                  fallback: { kind: "child-template", table: table("hidden", "Hidden"), fills: {} },
                },
              },
            ],
          },
        },
      },
    },
    specialization,
  );
}

/** StateNumber at 1 holding a button that adds one and a ValueCondition shown while the value is above 2. */
function filledValueCondition(): string {
  const { table, place } = libraryTables(
    ["state-number", "value-condition"],
    [
      EMPTY_FIXTURE,
      {
        path: "templates/bump.tsx",
        source: `import { hole } from "karst/templates";
export function Bump() {
  return <button id="bump" onClick={() => hole<(next: number) => void>("setValue", { kind: "scope-binding" })(hole<() => number>("value", { kind: "scope-binding" })() + 1)}>Add</button>;
}`,
      },
    ],
  );
  return place(table("state-number", "StateNumber"), {
    initial: { kind: "literal", value: 1 },
    content: {
      kind: "child-list",
      items: [
        {
          table: table("bump", "Bump"),
          fills: { value: scope("value"), setValue: scope("setValue") },
        },
        {
          table: table("value-condition", "ValueCondition"),
          fills: {
            subject: scope("value"),
            operator: literal("greater-than"),
            value: { kind: "literal", value: 2 },
            content: { kind: "child-template", table: table("empty", "Empty"), fills: {} },
          },
        },
      ],
    },
  });
}

/** A paragraph template `P<id>` rendering `<p id={id}>`. */
const PARAGRAPH = (id: string) => ({
  path: `templates/p-${id}.tsx`,
  source: `export function P${id}() { return <p id="${id}">${id}</p>; }`,
});

/**
 * A RecordDetail of project "first" with an InlineEditField on its title and a FieldSwitch of three
 * FieldCases (title equals "Zed", priority greater than 2, status equals "done") and a fallback.
 */
function filledFieldSwitch(): string {
  const { table, place } = libraryTables(
    ["record-detail", "inline-edit-field", "field-switch", "field-case"],
    [
      {
        path: "templates/detail-host.tsx",
        source: `import { hole } from "karst/templates";
export function DetailHost() {
  const selectedId: () => string | undefined = () => "first";
  return <main>{hole<JSX.Element>("detail")}</main>;
}`,
      },
      ...["zed", "high", "done", "none"].map(PARAGRAPH),
    ],
  );
  const paragraph = (id: string): TemplateFillValue => ({
    kind: "child-template",
    table: table(`p-${id}`, `P${id}`),
    fills: {},
  });
  const fieldCase = (field: string, operator: string, value: string | number, shown: string) => ({
    table: table("field-case", "FieldCase"),
    fills: {
      collection: literal("projects"),
      record: scope("record"),
      field: { kind: "field-path", path: [field] } as TemplateFillValue,
      operator: literal(operator),
      value: { kind: "literal", value } as TemplateFillValue,
      content: paragraph(shown),
    },
  });
  return place(table("detail-host", "DetailHost"), {
    detail: {
      kind: "child-template",
      table: table("record-detail", "RecordDetail"),
      fills: {
        collection: literal("projects"),
        id: scope("selectedId"),
        sections: {
          kind: "child-list",
          items: [
            {
              table: table("inline-edit-field", "InlineEditField"),
              fills: {
                collection: literal("projects"),
                id: scope("id"),
                record: scope("record"),
                field: { kind: "field-path", path: ["title"] },
                input: {
                  kind: "literal",
                  value: { name: "title", label: "Title", input: "text", required: true },
                },
              },
            },
            {
              table: table("field-switch", "FieldSwitch"),
              fills: {
                fallback: paragraph("none"),
                cases: {
                  kind: "child-list",
                  items: [
                    fieldCase("title", "equals", "Zed", "zed"),
                    fieldCase("priority", "greater-than", 2, "high"),
                    fieldCase("status", "equals", "done", "done"),
                  ],
                },
              },
            },
          ],
        },
      },
    },
  });
}

/** StateText at "draft" with a button that sets "done" and a FieldSwitch whose one ValueCase shows while the value equals "done". */
function filledValueSwitch(): string {
  const { table, place } = libraryTables(
    ["state-text", "field-switch", "value-case"],
    [
      ...["done", "none"].map(PARAGRAPH),
      {
        path: "templates/finish.tsx",
        source: `import { hole } from "karst/templates";
export function Finish() {
  return <button id="finish" onClick={() => hole<(next: string) => void>("setValue", { kind: "scope-binding" })("done")}>Finish</button>;
}`,
      },
    ],
  );
  const paragraph = (id: string): TemplateFillValue => ({
    kind: "child-template",
    table: table(`p-${id}`, `P${id}`),
    fills: {},
  });
  return place(table("state-text", "StateText"), {
    initial: literal("draft"),
    content: {
      kind: "child-list",
      items: [
        { table: table("finish", "Finish"), fills: { setValue: scope("setValue") } },
        {
          table: table("field-switch", "FieldSwitch"),
          fills: {
            fallback: paragraph("none"),
            cases: {
              kind: "child-list",
              items: [
                {
                  table: table("value-case", "ValueCase"),
                  fills: {
                    subject: scope("value"),
                    operator: literal("equals"),
                    value: literal("done"),
                    content: paragraph("done"),
                  },
                },
              ],
            },
          },
        },
      ],
    },
  });
}

/** One task row whose form takes the task's two links by default; sources complete from the schema. */
function filledTaskForm(action: "edit" | "create" = "edit"): string {
  const { table, place } = libraryTables(
    [action],
    [
      {
        path: "templates/task-row.tsx",
        source: `import { hole } from "karst/templates";
export function TaskRow() {
  const action = (rowId: string) => <div data-id={rowId}>{hole<JSX.Element>("action")}</div>;
  return <section>{action("t1")}</section>;
}`,
      },
    ],
  );
  const root = table("task-row", "TaskRow");
  const completed = libraryTemplateFillsV1(
    root,
    {
      action: {
        kind: "child-template",
        table: table(action, action === "edit" ? "EditRecordAction" : "CreateRecordAction"),
        fills: {
          collection: literal("tasks"),
          ...(action === "edit" ? { rowId: scope("rowId") } : {}),
        },
      },
    },
    {
      generation: "task-edit-runtime",
      routeLinks: [],
      collections: {
        projects: { key: "projects", descriptors: { title: { type: "text", required: true } } },
        people: { key: "people", descriptors: { name: { type: "text", required: true } } },
        tasks: {
          key: "tasks",
          descriptors: {
            label: { type: "text", required: true },
            project: { type: "relationship", collection: "projects", required: true },
            owner: { type: "relationship", collection: "people", required: false },
          },
        },
      },
    },
    (row) => row.template.export,
  );
  if (!completed.ok) throw new Error(JSON.stringify(completed));
  return place(root, completed.fills);
}

async function envelope(source: string): Promise<Uint8Array> {
  const history: ProgramAssemblyPorts["history"] = {
    loadAcceptedRevision: async (at) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: {
          source: {
            revision: 1,
            files: [
              {
                path: "src/schema.ts",
                kind: "module",
                bytes: new TextEncoder().encode(
                  'import { collection } from "karst/db"; export const Projects = collection("projects", { title: { type: "text", required: true }, priority: { type: "number" }, status: { type: "enum", values: ["draft", "done"] }, due: { type: "date" } }); export const ProjectComments = collection("comments", { body: { type: "text", required: true }, createdAt: { type: "date" }, project: { type: "relationship", collection: "projects", required: true } }); export const People = collection("people", { name: { type: "text", required: true } }); export const Tasks = collection("tasks", { label: { type: "text", required: true }, project: { type: "relationship", collection: "projects", required: true }, owner: { type: "relationship", collection: "people" } });',
                ),
              },
            ],
          },
          deliveryIntent: { clientArtifactId: IMAGE },
        },
        work: {},
      }) as never,
  };
  const assembled = await assembleProgram(
    { programId: "selection", files: [{ path: MAIN, source }], selector: SELECTOR },
    {
      records: {
        program: { readCatalogRecords: async () => new Map() },
        project: { readCatalogRecords: () => new Map() },
      },
      history,
      dependencies: TEMPLATE_DEPENDENCIES,
      hostAuthority: async () => ({
        clientLibraryId: PROGRAM_CLIENT_LIBRARY_ID,
        clientEcosystem: templateClientEcosystem(PROGRAM_CLIENT_ECOSYSTEM_ID),
        serverModules: {
          [serverInterpreterEnvironmentModulePath("karst/db")]:
            "export const findById = 1; export const find = 1; export const create = 1; export const update = 1;",
          [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;",
          // Every server image publishes the catalog helpers' bridge.
          [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
            "export const filterBarWhere = 1;",
        },
      }),
    },
  );
  if (!assembled.ok) throw new Error(JSON.stringify(assembled.diagnostics));
  const issued = await issueProgramClientSuccessor(
    {
      revision: {
        revisionId: `mpr1_b3:${"c".repeat(32)}`,
        baseRevisionId: null,
        material: assembled.material,
      },
      occurrence: await history.loadAcceptedRevision(SELECTOR),
    },
    { bases: savedBasis(assembled.basis) },
  );
  if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
  return issued.successor({ basis: null });
}

function filledDataSource(): string {
  const value = lowerTemplateExpressionSourceV1("(rows) => 2.5");
  if (!value.ok) throw new Error(JSON.stringify(value));
  const sources = ["data-source", "rows-table", "row-count"].map((name) => ({
    path: `templates/${name}.tsx`,
    source: readFileSync(
      resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`),
      "utf8",
    ),
  }));
  sources.push({
    path: "templates/search.tsx",
    source: `import { createSignal } from "solid-js";
import { hole } from "karst/templates";
export function Search() {
  const [text, setText] = createSignal("");
  const query: () => string = text;
  return <main><button id="search" onClick={() => setText("second")}>Search</button>{hole<JSX.Element>("content")}</main>;
}`,
  });
  const files = sources.map((file) => normalizeLibraryTemplateModuleV1(file.path, file.source));
  const table = (path: string, name: string) => {
    const result = prepareTemplate(
      files.find((file) => file.path === `templates/${path}.tsx`)!,
      name,
      { templateOrigin: "library" },
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.table;
  };
  const filled = fillTemplate(
    table("search", "Search"),
    {
      content: {
        kind: "child-template",
        table: table("data-source", "DataSource"),
        fills: {
          collection: literal("projects"),
          query: scope("query"),
          searchField: { kind: "field-path", path: ["title"] },
          views: {
            kind: "child-list",
            items: [
              {
                table: table("rows-table", "RowsTable"),
                fills: {
                  collection: literal("projects"),
                  rows: scope("rows"),
                  titleField: { kind: "field-path", path: ["title"] },
                  detailField: { kind: "field-path", path: ["priority"] },
                },
              },
              {
                table: table("row-count", "RowCount"),
                fills: {
                  collection: literal("projects"),
                  rows: scope("rows"),
                  label: literal("Loaded projects"),
                },
              },
              {
                table: table("row-count", "RowCount"),
                fills: {
                  collection: literal("projects"),
                  rows: scope("rows"),
                  label: literal("Fractional metric"),
                  value: { kind: "expression", nf: value.nf },
                },
              },
            ],
          },
        },
      },
    },
    {
      program: null,
      instanceKey: "shared",
      name: "Main",
      modules: files,
      profile: "relaxed",
    },
  );
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const placed = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
  });
  if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
  return placed.changed.find((file) => file.path === MAIN)!.text;
}

function filledComments(): string {
  return filledSection("record-comments", "RecordComments", {
    collection: literal("projects"),
    relatedCollection: literal("comments"),
    id: scope("id"),
    parentField: { kind: "field-path", path: ["projectId"] },
    bodyField: { kind: "field-path", path: ["body"] },
    createdAtField: { kind: "field-path", path: ["createdAt"] },
  });
}

/** RecordDetail of projects "first" with one section template. */
function filledSection(
  path: string,
  name: string,
  fills: Readonly<Record<string, TemplateFillValue>>,
): string {
  const sources = ["record-detail", path].map((name) => ({
    path: `templates/${name}.tsx`,
    source: readFileSync(
      resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`),
      "utf8",
    ),
  }));
  sources.push({
    path: "templates/detail-host.tsx",
    source: `import { hole } from "karst/templates";
export function DetailHost() {
  const selectedId: () => string | undefined = () => "first";
  return <main>{hole<JSX.Element>("detail")}</main>;
}`,
  });
  const files = sources.map((file) => normalizeLibraryTemplateModuleV1(file.path, file.source));
  const table = (path: string, name: string) => {
    const prepared = prepareTemplate(
      files.find((file) => file.path === `templates/${path}.tsx`)!,
      name,
      { templateOrigin: "library" },
    );
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return prepared.table;
  };
  const filled = fillTemplate(
    table("detail-host", "DetailHost"),
    {
      detail: {
        kind: "child-template",
        table: table("record-detail", "RecordDetail"),
        fills: {
          collection: literal("projects"),
          id: scope("selectedId"),
          sections: {
            kind: "child-list",
            items: [{ table: table(path, name), fills }],
          },
        },
      },
    },
    {
      program: null,
      instanceKey: "comments",
      name: "Main",
      modules: files,
      profile: "relaxed",
    },
  );
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const placed = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
  });
  if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
  return placed.changed.find((file) => file.path === MAIN)!.text;
}

function filledDerivedTable(): string {
  const sources = [
    { file: "data-source.tsx", name: "DataSource" },
    { file: "elements/data-table.gen.tsx", name: "DataTableElement" },
  ].map(({ file, name }) => {
    const path = `templates/${file}`;
    const source = readFileSync(
      resolve(process.cwd(), `packages/catalog/src/templates/${file}`),
      "utf8",
    );
    const module = normalizeLibraryTemplateModuleV1(path, source);
    const prepared = prepareTemplate(module, name, { templateOrigin: "library" });
    if (!prepared.ok) throw new Error(JSON.stringify(prepared));
    return { module, table: prepared.table };
  });
  const root = sources[0]!.table;
  const completed = libraryTemplateFillsV1(
    root,
    {
      collection: literal("projects"),
      views: {
        kind: "child-list",
        items: [
          {
            table: sources[1]!.table,
            fills: {
              rows: scope("rows"),
              columns: {
                kind: "literal",
                value: [
                  { key: "title", header: "Project" },
                  { key: "priority", header: "Priority" },
                ],
              },
              initialSort: { kind: "literal", value: { key: "priority", descending: true } },
              searchable: { kind: "literal", value: true },
            },
          },
        ],
      },
    },
    {
      generation: "derived-table-runtime",
      routeLinks: [],
      collections: {
        projects: {
          key: "projects",
          descriptors: {
            title: { type: "text", required: true },
            priority: { type: "number", required: false },
          },
        },
      },
    },
    (table) => table.template.export,
  );
  if (!completed.ok) throw new Error(JSON.stringify(completed));
  const filled = fillTemplate(root, completed.fills, {
    program: null,
    instanceKey: "derived",
    name: "Main",
    modules: sources.map((row) => row.module),
    profile: "relaxed",
  });
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  expect(filled.declarations).toEqual([]);
  const placed = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
  });
  if (placed.kind !== "applied") throw new Error(JSON.stringify(placed));
  return placed.changed.find((file) => file.path === MAIN)!.text;
}

async function mountSource(
  source: string,
  dispatch: (call: ProgramClientCrossHostCall) => Promise<unknown>,
) {
  const store = installClientExecution();
  cleanup.push(() => store.dispose());
  const installed = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: Object.freeze({ ...solidWeb, ...solid }),
    ecosystem: templateEcosystem(
      PROGRAM_CLIENT_ECOSYSTEM_ID,
      Object.freeze({
        ...button,
        ...comments,
        ...createRecordForm,
        ...detailList,
        ...recordDetailView,
        ...recordValue,
        ...readableLabel,
        ...dataTable,
        ...actionMenu,
        ...filterBar,
        ...inlineField,
        ...statistic,
        ...sheet,
        ...dialog,
        ...switchUi,
        ...toast,
        ...callout,
        ...loadingState,
        ...errorState,
        ...emptyState,
        ...button,
      }),
    ),
  };
  const image: ProgramClientImagePort = {
    current: () => installed,
    resolveExport: (installation, path, name) =>
      resolveClientImageExport(installation as typeof store, path, name),
    onSuperseded: () => () => undefined,
    hostDiagnostic: clientHostDiagnostic,
  };
  const host = document.body.appendChild(document.createElement("main"));
  const failures: ClientInterpreterFailure[] = [];
  const result = await mountProgramClient(await envelope(source), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: { dispatch },
    onFailure: (failure) => failures.push(failure),
  });
  if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
  cleanup.unshift(() => result.mount.dispose());
  return { host, failures };
}

it("starts empty without fetching, selects each row, and shows the empty state for a missing record", async () => {
  const source = filledSelection();
  const calls: ProgramClientCrossHostCall[] = [];
  const { host, failures } = await mountSource(source, async (call) => {
    calls.push(call);
    const id = call.args[0];
    return id === "missing" ? null : { id, title: `Project ${String(id)}` };
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  // Beside shows no panel until a record is picked; each pick enters a new panel.
  const panel = () => host.querySelector<HTMLElement>("div.rounded-xl.border");
  await until(() => expect(host.querySelectorAll("[data-id] button")).toHaveLength(3));
  expect(panel()).toBeNull();
  expect(host.textContent).not.toContain("No record selected.");
  expect(calls).toEqual([]);
  const panels: HTMLElement[] = [];
  for (const id of ["first", "second", "missing"]) {
    host.querySelector<HTMLButtonElement>(`[data-id="${id}"] button`)!.click();
    await until(() =>
      expect(panel()?.textContent).toContain(
        id === "missing" ? "No record selected." : `Project ${id}`,
      ),
    );
    panels.push(panel()!);
  }
  expect(new Set(panels).size).toBe(3);
  expect(panels.every((element) => element.classList.contains("animate-in"))).toBe(true);
  expect(calls.map((call) => call.args)).toEqual([["first"], ["second"], ["missing"]]);
  expect(failures).toEqual([]);
});

it.each(["sheet", "dialog"] as const)(
  "Selection %s opens, closes and reopens the same record",
  async (open) => {
    const calls: ProgramClientCrossHostCall[] = [];
    const title = open === "dialog" ? "Selected project" : undefined;
    const { host, failures } = await mountSource(filledSelection(open, title), async (call) => {
      calls.push(call);
      return { id: call.args[0], title: `Project ${String(call.args[0])}` };
    });
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    const overlay = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => expect(host.querySelectorAll("[data-id] button")).toHaveLength(3));
    expect(overlay()).toBeNull();
    expect(calls).toEqual([]);
    for (let opening = 0; opening < 2; opening += 1) {
      host.querySelector<HTMLButtonElement>('[data-id="first"] button')!.click();
      await until(() => expect(overlay()?.textContent).toContain("Project first"));
      const labelId = overlay()!.getAttribute("aria-labelledby")!;
      expect(document.getElementById(labelId)?.textContent).toBe(title ?? "projects");
      expect(overlay()!.querySelector("h2")?.classList.contains("sr-only")).toBe(true);
      expect(host.textContent).not.toContain("Project first");
      if (open === "sheet") expect(overlay()!.classList.contains("right-0")).toBe(true);
      [...overlay()!.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === "Close")!
        .click();
      await until(() => expect(overlay()).toBeNull());
      expect(document.body.textContent).not.toContain("Project first");
    }
    // The reopened detail reads the Router query's cached load of the same id.
    expect(calls.map((call) => call.args)).toEqual([["first"]]);
    expect(failures).toEqual([]);
  },
);

it("one DataSource load feeds two views; a query change reloads once with explicit search text", async () => {
  const calls: ProgramClientCrossHostCall[] = [];
  const { host, failures } = await mountSource(filledDataSource(), async (call) => {
    calls.push(call);
    return call.args[0] === "second"
      ? [{ id: "second", title: "Second project", priority: 2.5 }]
      : [
          { id: "first", title: "First project", priority: 1.5 },
          { id: "second", title: "Second project", priority: 2.5 },
        ];
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  await until(() => expect(host.querySelectorAll("tbody tr")).toHaveLength(2));
  expect(host.textContent).toContain("Loaded projects2");
  expect(host.textContent).toContain("Fractional metric2.5");
  expect(calls.map((call) => call.args)).toEqual([["", {}]]);
  host.querySelector<HTMLButtonElement>("#search")!.click();
  await until(() => expect(host.querySelectorAll("tbody tr")).toHaveLength(1));
  expect(host.textContent).toContain("Loaded projects1");
  expect(calls.map((call) => call.args)).toEqual([
    ["", {}],
    ["second", {}],
  ]);
  expect(failures).toEqual([]);
});

it("renders a generated DataTableElement with schema columns, initial sort and client search", async () => {
  const calls: ProgramClientCrossHostCall[] = [];
  const { host, failures } = await mountSource(filledDerivedTable(), async (call) => {
    calls.push(call);
    return [
      { id: "first", title: "Alpha", priority: 1 },
      { id: "second", title: "Beta", priority: 2 },
    ];
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const rows = () => [...host.querySelectorAll("tbody tr")].map((row) => row.textContent);
  await until(() => expect(rows()).toEqual(["Beta2", "Alpha1"]));
  expect([...host.querySelectorAll("th")].map((cell) => cell.textContent?.trim())).toEqual([
    "Project",
    "Priority",
  ]);
  // The sort shows as a chevron; its direction is the header's aria-sort.
  expect([...host.querySelectorAll("th")].map((cell) => cell.getAttribute("aria-sort"))).toEqual([
    null,
    "descending",
  ]);
  const search = host.querySelector<HTMLInputElement>('input[placeholder="Search"]')!;
  search.value = "Alpha";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await until(() => expect(rows()).toEqual(["Alpha1"]));
  expect(calls).toHaveLength(1);
  expect(failures).toEqual([]);
});

it("Conditional over selectedId hides the detail until a selection; negate shows the empty state instead", async () => {
  for (const negate of [false, true]) {
    const calls: ProgramClientCrossHostCall[] = [];
    const { host, failures } = await mountSource(
      filledConditionalSelection(negate),
      async (call) => {
        calls.push(call);
        return { id: call.args[0], title: `Project ${String(call.args[0])}` };
      },
    );
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    await until(() => expect(host.querySelectorAll("[data-id] button")).toHaveLength(3));
    // Beside renders the detail only once a record is picked, so neither branch shows yet.
    expect(host.querySelector("#empty")).toBeNull();
    expect(host.textContent).not.toContain("No record selected.");
    host.querySelector<HTMLButtonElement>('[data-id="first"] button')!.click();
    await until(() => expect(host.textContent).toContain("Project first"));
    expect(host.querySelector("#empty")).toBeNull();
    expect(calls.map((call) => call.args)).toEqual([["first"]]);
    expect(failures).toEqual([]);
    for (const dispose of cleanup.splice(0)) dispose();
    flush();
    document.body.replaceChildren();
  }
});

it("Boundary shows skeleton rows, then ErrorState on a throwing load; Try again reloads the content", async () => {
  const settle: { resolve: (value: unknown) => void; reject: (error: unknown) => void }[] = [];
  const { host, failures } = await mountSource(
    filledBoundary(),
    () => new Promise((resolve, reject) => settle.push({ resolve, reject })),
  );
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  await until(() => expect(settle).toHaveLength(1));
  // The skeleton rows carry the status name for assistive technology.
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Loading...");
  settle[0]!.reject(new Error("load failed"));
  // ErrorState: a plain Error's text is not the person's to read.
  await until(() =>
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Something went wrong.Try again",
    ),
  );
  host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
  await until(() => expect(settle).toHaveLength(2));
  settle[1]!.resolve("Loaded");
  await until(() => expect(host.querySelector("#loaded")?.textContent).toBe("Loaded"));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(failures).toEqual([]);
});

it("StateBoolean shares its value with a ToggleControl and a Conditional; initial sets the starting value", async () => {
  for (const initial of [undefined, true] as const) {
    const { host, failures } = await mountSource(filledToggle(initial), async () => {
      throw new Error("no server calls");
    });
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    const input = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await until(() => expect(host.textContent).toContain("Show completed"));
    expect(input().checked).toBe(initial === true);
    expect(host.querySelector("#empty") !== null).toBe(initial === true);
    for (const shown of [initial !== true, initial === true]) {
      input().click();
      await until(() => expect(host.querySelector("#empty") !== null).toBe(shown));
      expect(input().checked).toBe(shown);
    }
    expect(failures).toEqual([]);
    for (const dispose of cleanup.splice(0)) dispose();
    flush();
    document.body.replaceChildren();
  }
});

it("a RecordDetail comments section lists the server's createdAt order, posts with the parent id, and reloads once on revalidation", async () => {
  const calls: ProgramClientCrossHostCall[] = [];
  const thread = [
    { id: "c1", body: "Oldest", author: null, createdAt: new Date(Date.now() - 7_200_000) },
    { id: "c2", body: "Newer", author: null, createdAt: new Date(Date.now() - 60_000) },
  ];
  let detailEntry: string | undefined;
  const { host, failures } = await mountSource(filledComments(), async (call) => {
    calls.push(call);
    // RecordDetail's load starts first; RecordComments renders only under the loaded record.
    detailEntry ??= call.entryId;
    if (call.entryId === detailEntry) return { id: "first", title: "Project first" };
    if (call.args.length === 2) {
      thread.push({ id: "c3", body: String(call.args[1]), author: null, createdAt: new Date() });
      return undefined;
    }
    return [...thread];
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const bodies = () =>
    [...host.querySelectorAll("li p:last-child")].map((node) => node.textContent);
  await until(() => expect(bodies()).toEqual(["Oldest", "Newer"]));
  expect(host.textContent).toContain("Project first");
  const area = host.querySelector("textarea")!;
  area.value = "Shipped on Monday";
  area.dispatchEvent(new InputEvent("input", { bubbles: true }));
  flush();
  [...host.querySelectorAll("button")].find((button) => button.textContent === "Send")!.click();
  await until(() => expect(calls.some((call) => call.args.length === 2)).toBe(true));
  // A program gets no live refresh: the thread reloads when its query revalidates (its poll).
  expect(bodies()).toEqual(["Oldest", "Newer"]);
  revalidate();
  await until(() => expect(bodies()).toEqual(["Oldest", "Newer", "Shipped on Monday"]));
  const commentCalls = calls
    .filter((call) => call.entryId !== detailEntry)
    .map((call) => call.args);
  expect(commentCalls).toEqual([["first"], ["first", "Shipped on Monday"], ["first"]]);
  expect(calls.filter((call) => call.entryId === detailEntry)).toHaveLength(2);
  expect(failures).toEqual([]);
});

it("RelatedRecordList shows its heading while the rows load, and the count once they arrive", async () => {
  let detailEntry: string | undefined;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const { host, failures } = await mountSource(
    filledSection("related-record-list", "RelatedRecordList", {
      collection: literal("projects"),
      relatedCollection: literal("tasks"),
      id: scope("id"),
      parentField: { kind: "field-path", path: ["projectId"] },
      title: literal("Tasks"),
      columns: { kind: "literal", value: [{ key: "title", header: "Title" }] },
    }),
    async (call) => {
      detailEntry ??= call.entryId;
      if (call.entryId === detailEntry) return { id: "first", title: "Project first" };
      await held;
      return [{ id: "t1", title: "Write the brief", projectId: "first" }];
    },
  );
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const heading = () => host.querySelector("h3");
  await until(() => expect(host.querySelector('[data-shape="rows"]')).not.toBeNull());
  expect(heading()?.textContent?.trim()).toBe("Tasks");
  release();
  await until(() => expect(heading()?.textContent).toBe("Tasks (1)"));
  expect(failures).toEqual([]);
});

it("EditRecordAction with two links moves a task to another project and clears its optional owner", async () => {
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const shown = (text: string) =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
      (row) => row.textContent?.trim() === text,
    );
  const option = (label: string) =>
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (row) => row.textContent?.trim() === label,
    );
  const restore = { resize: globalThis.ResizeObserver, scroll: Element.prototype.scrollIntoView };
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as never;
  Element.prototype.scrollIntoView = () => undefined;
  try {
    const options: Readonly<Record<string, unknown>> = {
      projectId: [
        { value: "p1", label: "Alpha" },
        { value: "p2", label: "Beta" },
      ],
      ownerId: [{ value: "u1", label: "Ada" }],
    };
    const pickers = [
      { label: "Project", current: "Alpha", pick: "Beta" },
      // Picking the selected option again deselects it.
      { label: "Owner", current: "Ada", pick: "Ada" },
    ] as const;
    const calls: ProgramClientCrossHostCall[] = [];
    const { failures } = await mountSource(filledTaskForm(), async (call) => {
      calls.push(call);
      // The server entries: each picker's labelled options by link name, findById(id), update(id, data).
      if (call.args.length === 1)
        return (
          options[call.args[0] as string] ?? {
            id: call.args[0],
            label: "Ship",
            projectId: "p1",
            ownerId: "u1",
          }
        );
      return undefined;
    });
    await until(() => expect(shown("Edit")).toHaveLength(1));
    shown("Edit")[0]!.click();
    for (const row of pickers) {
      const trigger = () =>
        document.body.querySelector<HTMLElement>(`button[aria-label="${row.label}"]`);
      await until(() => expect(trigger()?.textContent).toContain(row.current));
      trigger()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
      trigger()!.click();
      let picked: HTMLElement | undefined;
      await until(() => {
        picked = option(row.pick);
        expect(picked).toBeDefined();
      });
      picked!.click();
      await until(() =>
        expect(trigger()?.textContent?.includes(row.pick)).toBe(row.pick !== row.current),
      );
    }
    // Each link loaded its own target once.
    expect(
      calls
        .filter((call) => call.args.length === 1)
        .map((call) => call.args[0])
        .sort(),
    ).toEqual(["ownerId", "projectId", "t1"]);
    // Save writes at once, without a confirmation dialog.
    shown("Save")[0]!.click();
    await until(() => expect(calls.filter((call) => call.args.length === 2)).toHaveLength(1));
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(calls.find((call) => call.args.length === 2)!.args).toEqual([
      "t1",
      { label: "Ship", projectId: "p2", ownerId: null },
    ]);
    expect(failures).toEqual([]);
  } finally {
    globalThis.ResizeObserver = restore.resize;
    Element.prototype.scrollIntoView = restore.scroll;
  }
});

it("CreateRecordAction with a required and an optional link creates with the picked project and no owner", async () => {
  const restore = installCatalogDomShims();
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const option = (label: string) =>
    [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (row) => row.textContent?.trim() === label,
    );
  const trigger = (label: string) =>
    document.body.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  try {
    const options: Readonly<Record<string, unknown>> = {
      projectId: [{ value: "p1", label: "Alpha" }],
      ownerId: [{ value: "u1", label: "Ada" }],
    };
    const calls: ProgramClientCrossHostCall[] = [];
    const { host, failures } = await mountSource(filledTaskForm("create"), async (call) => {
      calls.push(call);
      // The server entries: each picker's labelled options by link name, then create(data).
      return typeof call.args[0] === "string" ? options[call.args[0]] : undefined;
    });
    const created = () => calls.filter((call) => typeof call.args[0] !== "string");
    // The form is in the dialog, outside the host.
    const submit = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Create",
      )!;
    // New opens the create dialog.
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "New")!
      .click();
    await until(() => {
      expect(trigger("Project")).not.toBeNull();
      expect(trigger("Owner")).not.toBeNull();
    });
    const label = document.body.querySelector<HTMLInputElement>(
      'input[type="text"], input:not([type])',
    )!;
    label.value = "Ship";
    label.dispatchEvent(new InputEvent("input", { bubbles: true }));
    // The required link refuses an empty pick; the optional one does not.
    submit().click();
    await until(() => expect(document.body.textContent).toContain("Required: Project"));
    expect(created()).toEqual([]);
    trigger("Project")!.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    trigger("Project")!.click();
    let picked: HTMLElement | undefined;
    await until(() => {
      picked = option("Alpha");
      expect(picked).toBeDefined();
    });
    picked!.click();
    await until(() => expect(trigger("Project")?.textContent).toContain("Alpha"));
    submit().click();
    await until(() => expect(created()).toHaveLength(1));
    expect(created()[0]!.args).toEqual([{ label: "Ship", projectId: "p1" }]);
    expect(failures).toEqual([]);
  } finally {
    restore();
  }
});

it("a FieldCondition section compares the loaded record's field: equals, greater-than, before-now, and a null field", async () => {
  const day = 86_400_000;
  const cases: readonly {
    readonly condition: Readonly<Record<string, TemplateFillValue>>;
    readonly record: Readonly<Record<string, unknown>>;
    readonly shown: boolean;
  }[] = [
    {
      condition: {
        field: { kind: "field-path", path: ["status"] },
        operator: literal("equals"),
        value: literal("done"),
      },
      record: { status: "done" },
      shown: true,
    },
    {
      condition: {
        field: { kind: "field-path", path: ["status"] },
        operator: literal("equals"),
        value: literal("done"),
      },
      record: { status: "draft" },
      shown: false,
    },
    {
      condition: {
        field: { kind: "field-path", path: ["priority"] },
        operator: literal("greater-than"),
        value: { kind: "literal", value: 2 },
      },
      record: { priority: 3 },
      shown: true,
    },
    {
      condition: {
        field: { kind: "field-path", path: ["priority"] },
        operator: literal("greater-than"),
        value: { kind: "literal", value: 2 },
      },
      record: { priority: 1 },
      shown: false,
    },
    {
      condition: { field: { kind: "field-path", path: ["due"] }, operator: literal("before-now") },
      record: { due: new Date(Date.now() - day) },
      shown: true,
    },
    {
      condition: { field: { kind: "field-path", path: ["due"] }, operator: literal("before-now") },
      record: { due: new Date(Date.now() + day) },
      shown: false,
    },
    {
      condition: { field: { kind: "field-path", path: ["due"] }, operator: literal("before-now") },
      record: { due: null },
      shown: false,
    },
    {
      condition: {
        field: { kind: "field-path", path: ["priority"] },
        operator: literal("not-equals"),
        value: { kind: "literal", value: 2 },
      },
      record: { priority: null },
      shown: false,
    },
  ];
  for (const { condition, record, shown } of cases) {
    const { host, failures } = await mountSource(filledFieldCondition(condition), async () => ({
      id: "first",
      title: "Project first",
      ...record,
    }));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    await until(() => expect(host.querySelector(shown ? "#shown" : "#hidden")).not.toBeNull());
    expect(
      host.querySelector(shown ? "#hidden" : "#shown"),
      JSON.stringify({ condition, record }),
    ).toBeNull();
    expect(failures).toEqual([]);
    for (const dispose of cleanup.splice(0)) dispose();
    flush();
    document.body.replaceChildren();
  }
});

it("a FieldCondition compares a date field before and after a date literal lowered to local midnight", async () => {
  // The schema's specialization of a date field's value: `Date`, so the literal lowers to `new Date("…T00:00:00")`.
  const dateValue: TemplateSpecializationLookup = ({ template, slot }) =>
    template.export === "FieldCondition" && slot === "value"
      ? { ok: true, fact: { kind: "candidates", type: { kind: "date" } } }
      : undefined;
  const due = new Date(2026, 5, 1);
  const cases = [
    ["before", "2100-01-01", true],
    ["before", "2020-01-01", false],
    ["after", "2020-01-01", true],
    ["after", "2100-01-01", false],
  ] as const;
  for (const [operator, value, shown] of cases) {
    const source = filledFieldCondition(
      {
        field: { kind: "field-path", path: ["due"] },
        operator: literal(operator),
        value: literal(value),
      },
      dateValue,
    );
    expect(source).toContain(`new Date("${value}T00:00:00")`);
    const { host, failures } = await mountSource(source, async () => ({
      id: "first",
      title: "Project first",
      due,
    }));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    await until(() => expect(host.querySelector(shown ? "#shown" : "#hidden")).not.toBeNull());
    expect(host.querySelector(shown ? "#hidden" : "#shown"), `${operator} ${value}`).toBeNull();
    expect(failures).toEqual([]);
    for (const dispose of cleanup.splice(0)) dispose();
    flush();
    document.body.replaceChildren();
  }
});

it("a ValueCondition over a StateNumber reveals its content once the value is above 2", async () => {
  const { host, failures } = await mountSource(filledValueCondition(), async () => {
    throw new Error("no server calls");
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const bump = () => host.querySelector<HTMLButtonElement>("#bump")!;
  await until(() => expect(bump()).not.toBeNull());
  expect(host.querySelector("#empty")).toBeNull();
  bump().click();
  flush();
  expect(host.querySelector("#empty")).toBeNull();
  bump().click();
  await until(() => expect(host.querySelector("#empty")).not.toBeNull());
  expect(failures).toEqual([]);
});

it("a FieldSwitch shows only its first matching FieldCase or the fallback, and the panel follows an inline edit once revalidated", async () => {
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  const panels = (host: HTMLElement) =>
    ["zed", "high", "done", "none"].filter((id) => host.querySelector(`#${id}`) !== null);
  const source = filledFieldSwitch();
  expect(source.match(/<Match\b/gu)).toHaveLength(3);
  const cases = [
    { record: { title: "First", priority: 3, status: "done" }, shown: "high" },
    { record: { title: "First", priority: 1, status: "done" }, shown: "done" },
    { record: { title: "First", priority: null, status: "draft" }, shown: "none" },
  ] as const;
  for (const { record, shown } of cases) {
    const { host, failures } = await mountSource(source, async () => ({ id: "first", ...record }));
    await until(() => expect(panels(host)).toEqual([shown]));
    expect(failures).toEqual([]);
    for (const dispose of cleanup.splice(0)) dispose();
    flush();
    document.body.replaceChildren();
  }
  const stored: Record<string, unknown> = {
    id: "first",
    title: "First",
    priority: 3,
    status: "done",
  };
  const writes: unknown[][] = [];
  const { host, failures } = await mountSource(source, async (call) => {
    // findById(id) or the inline edit's update(id, value).
    if (call.args.length === 2) {
      writes.push([...call.args]);
      stored.title = call.args[1];
      return undefined;
    }
    return { ...stored };
  });
  const buttonNamed = (text: string) =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === text,
    );
  await until(() => expect(panels(host)).toEqual(["high"]));
  host.querySelector<HTMLButtonElement>('button[aria-label="Edit Title"]')!.click();
  flush();
  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
  input.value = "Zed";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  flush();
  buttonNamed("Save")!.click();
  await until(() => expect(writes).toEqual([["first", "Zed"]]));
  // A program gets no live refresh: the record reloads when its query revalidates (its poll).
  expect(panels(host)).toEqual(["high"]);
  revalidate();
  await until(() => expect(panels(host)).toEqual(["zed"]));
  expect(failures).toEqual([]);
});

it("a FieldSwitch with one ValueCase over StateText swaps the fallback for the case when the text changes", async () => {
  const { host, failures } = await mountSource(filledValueSwitch(), async () => {
    throw new Error("no server calls");
  });
  const until = (check: () => void) =>
    vi.waitFor(() => {
      flush();
      check();
    });
  await until(() => expect(host.querySelector("#none")).not.toBeNull());
  expect(host.querySelector("#done")).toBeNull();
  host.querySelector<HTMLButtonElement>("#finish")!.click();
  await until(() => expect(host.querySelector("#done")).not.toBeNull());
  expect(host.querySelector("#none")).toBeNull();
  expect(failures).toEqual([]);
});

it.each(["edit", "create", "field-filter"] as const)(
  "%s relationship loader returns relationshipOptions for the collection's link",
  async (template) => {
    const calls: unknown[] = [];
    const options = [
      { value: "p2", label: "Alpha" },
      { value: "p1", label: "beta" },
    ];
    const load = relationshipLoader(template, async (query) => {
      calls.push(query);
      return options;
    });
    expect(await load()).toBe(options);
    expect(calls).toEqual([{ collection: "tasks", field: "projectId" }]);
  },
);

it.each(["edit", "create"] as const)(
  "%s relationship picker admits 500 options and fails visibly at 501",
  async (template) => {
    const restore = installCatalogDomShims();
    const source = filledTaskForm(template);
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    try {
      for (const size of [500, 501]) {
        const calls: unknown[] = [];
        // relationshipOptions refuses above 500 targets (db's collection runtime).
        const load = relationshipLoader(template, async (query) => {
          calls.push(query);
          if (size > 500)
            throw Object.assign(
              new Error(
                "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
              ),
              { code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY" },
            );
          return Array.from({ length: size }, (_, index) => ({
            value: `p${index}`,
            label: `Project ${index}`,
          }));
        });
        const { host, failures } = await mountSource(source, async (call) => {
          // The owner link loads no options; the project link runs the authored loader.
          if (call.args[0] === "ownerId") return [];
          if (call.args[0] !== "projectId")
            return { id: "t1", label: "Ship", projectId: "p0", ownerId: null };
          return await load();
        });
        const action = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === (template === "edit" ? "Edit" : "New"),
        )!;
        action.click();
        const trigger = () =>
          document.body.querySelector<HTMLButtonElement>('button[aria-label="Project"]');
        if (size === 500) {
          // While the options load the picker is a disabled stand-in.
          await until(() => expect(trigger()?.disabled).toBe(false));
          trigger()!.dispatchEvent(
            new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
          );
          trigger()!.click();
          await until(() =>
            expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(500),
          );
        } else {
          await until(() =>
            expect(document.body.textContent).toContain("Something went wrong.Try again"),
          );
          // The picker stays in place, disabled, over ErrorState and its Try again; no code shows.
          expect(document.body.textContent).not.toContain("KST_");
          expect(trigger()!.disabled).toBe(true);
          expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
        }
        expect(calls).toEqual([{ collection: "tasks", field: "projectId" }]);
        expect(failures).toEqual([]);
        for (const dispose of cleanup.splice(0)) dispose();
        flush();
        document.body.replaceChildren();
      }
    } finally {
      restore();
    }
  },
);
