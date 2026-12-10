// @vitest-environment jsdom
import {
  TEMPLATE_DEPENDENCIES,
  templateClientEcosystem,
  templateEcosystem,
  templateRouterHistory,
  templateRouterOwner,
} from "./fixtures/installed-ecosystem";
/** Filter, FieldFilter and RowsEach composition through production program assembly and catalog TextField/DataTable/FilterBar/InlineField. */
import { readFileSync } from "node:fs";
import { relationshipLoader } from "./fixtures/relationship-options";
import { resolve } from "node:path";
import { revalidate } from "@solidjs/router";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import {
  fillTemplate,
  placeFilledTemplate,
  prepareTemplate,
  type TemplateFillValue,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import type { JsonValue } from "@karst/nf-core";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import { decodeTransportTuple, encodeTransportTuple } from "@karst/server-operation";
import type {
  ProgramClientImagePort,
  ProgramClientCrossHostCall,
} from "@karst/client-runtime/program-client-binding";
import type { ClientInterpreterFailure } from "@karst/client-runtime/shared-client-adapter";
import { asReleaseImageId } from "@karst/atlas";
import type { AcceptedProjectRevisionSelectorV2 } from "../../../authoring/src/project-history-metadata";
import { serverInterpreterEnvironmentModulePath } from "../../../app-host/src/publication";
import { normalizeLibraryTemplateModuleV1 } from "../../../project-service/src/library-templates";
import {
  assembleProgram,
  type ProgramAssemblyPorts,
} from "../../../project-service/src/program-assembly";
import { issueProgramClientSuccessor } from "../../../project-service/src/program-client-successor-issuer";
import { savedBasis } from "../../../project-service/test/helpers/program-basis-port";
import * as textField from "../../../catalog/src/solid/ui/text-field";
import * as actionMenu from "../../../catalog/src/solid/composite/action-menu";
import * as dataTable from "../../../catalog/src/solid/composite/data-table";
import * as recordCards from "../../../catalog/src/solid/composite/record-cards";
import * as recordListView from "../../../catalog/src/solid/composite/record-list-view";
import * as toast from "../../../catalog/src/solid/ui/toast";
import * as callout from "../../../catalog/src/solid/ui/callout";
import * as loadingState from "../../../catalog/src/solid/composite/loading-state";
import * as errorState from "../../../catalog/src/solid/composite/error-state";
import * as emptyState from "../../../catalog/src/solid/composite/empty-state";
import * as button from "../../../catalog/src/solid/ui/button";
import * as filterBar from "../../../catalog/src/solid/composite/filter-bar";
import * as recordTimeline from "../../../catalog/src/solid/composite/record-timeline";
import * as inlineField from "../../../catalog/src/solid/composite/inline-field";
import * as recordValue from "../../../catalog/src/solid/composite/record-value";
import * as recordRoutes from "../../../catalog/src/solid/record-routes";
import { installCatalogDomShims } from "../../../catalog/test/solid-harness";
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
const MAIN = "karst-programs/bulk/Main.tsx";
const IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
const SELECTOR: AcceptedProjectRevisionSelectorV2 = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
};
/** Chart stand-ins (no canvas in jsdom): each records every data value it renders. */
const drawn: { data: unknown }[] = [];
const recordedChart = (props: { data: unknown }) => {
  solid.createRenderEffect(
    () => JSON.parse(JSON.stringify(props.data)) as unknown,
    (data) => {
      drawn.push({ data });
    },
  );
  return document.createElement("canvas");
};
const charts = { BarChart: recordedChart, DonutChart: recordedChart, PieChart: recordedChart };
let restore: () => void;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore());
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });
const FIELDS: JsonValue = [
  { name: "status", label: "Status", kind: "enum", options: ["active", "archived"] },
  { name: "due", label: "Due", kind: "date" },
  { name: "points", label: "Points", kind: "number" },
];
const files = [
  "filter",
  "field-filter",
  "record-list",
  "data-source",
  "rows-table",
  "rows-chart",
  "rows-timeline",
  "conditional",
  "rows-each",
  "field-value",
  "inline-edit-field",
].map((name) =>
  normalizeLibraryTemplateModuleV1(
    `templates/${name}.tsx`,
    readFileSync(resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`), "utf8"),
  ),
);
const table = (path: string, name: string) => {
  const result = prepareTemplate(
    files.find((file) => file.path === `templates/${path}.tsx`)!,
    name,
    { templateOrigin: "library" },
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.table;
};
function placed(
  root: TemplateSlotTable,
  fills: Readonly<Record<string, TemplateFillValue>>,
): string {
  const filled = fillTemplate(root, fills, {
    program: null,
    instanceKey: "search",
    name: "Main",
    modules: files,
    profile: "relaxed",
  });
  if (filled.kind !== "filled") throw new Error(JSON.stringify(filled));
  const applied = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: [],
    operations: placeFilledTemplate(filled, { kind: "module", path: MAIN, export: "default" }),
  });
  if (applied.kind !== "applied") throw new Error(JSON.stringify(applied));
  return applied.changed.find((file) => file.path === MAIN)!.text;
}
/**
 * A loader's answer: DataSource's rows, or RecordList's page, whose total (the count without the bar's
 * filters) is there only while the bar filters.
 */
function loaded(
  view: "RecordList" | "DataSource",
  rows: readonly unknown[],
  args: readonly unknown[],
  all: readonly unknown[],
): unknown {
  if (view === "DataSource") return rows;
  const filters = args[1] as Readonly<Record<string, unknown>> | undefined;
  return {
    rows,
    total: filters === undefined || Object.keys(filters).length === 0 ? undefined : all.length,
  };
}

function source(
  view: "RecordList" | "DataSource",
  outer: "Filter" | "FieldFilter" = "Filter",
  relationship = false,
  dateTime = false,
): string {
  const collection = { kind: "literal", value: relationship ? "tasks" : "projects" } as const;
  // The due field's values carry a time: its filter picks the viewer's local days.
  const dateTimeFill: Readonly<Record<string, TemplateFillValue>> = dateTime
    ? { dateTime: { kind: "literal", value: ["due"] } }
    : {};
  const rowsTable = table("rows-table", "RowsTable");
  const bound: Readonly<Record<string, TemplateFillValue>> =
    outer === "Filter"
      ? {
          query: scope("query"),
          searchField: { kind: "field-path", path: [relationship ? "label" : "title"] },
        }
      : view === "RecordList"
        ? // RecordList takes its filter inputs itself, in its toolbar, and owns Clear filters.
          {
            filterFields: {
              kind: "literal",
              value: relationship
                ? [{ name: "projectId", label: "Project", kind: "relationship" }]
                : FIELDS,
            },
            ...dateTimeFill,
            // The host derives it from filterFields; this direct fill gives it.
            ...(relationship
              ? { relationshipFilters: { kind: "literal", value: true } as TemplateFillValue }
              : {}),
          }
        : { filters: scope("filters") };
  const content: { table: TemplateSlotTable; fills: Readonly<Record<string, TemplateFillValue>> } =
    view === "RecordList"
      ? {
          table: table("record-list", "RecordList"),
          fills: {
            collection,
            ...bound,
            titleField: { kind: "field-path", path: [relationship ? "label" : "title"] } as const,
            detailField: {
              kind: "field-path",
              path: [relationship ? "projectId" : "status"],
            } as const,
            sortDescending: { kind: "literal", value: false } as const,
            presentation: { kind: "literal", value: "table" } as const,
          },
        }
      : {
          table: table("data-source", "DataSource"),
          fills: {
            collection,
            ...bound,
            views: {
              kind: "child-list",
              items: [
                {
                  table: rowsTable,
                  fills: {
                    collection,
                    rows: scope("rows"),
                    titleField: { kind: "field-path", path: [relationship ? "label" : "title"] },
                    detailField: {
                      kind: "field-path",
                      path: [relationship ? "projectId" : "status"],
                    },
                  },
                },
              ],
            } as TemplateFillValue,
          },
        };
  if (outer === "FieldFilter" && view === "RecordList") return placed(content.table, content.fills);
  return placed(
    outer === "Filter" ? table("filter", "Filter") : table("field-filter", "FieldFilter"),
    {
      collection,
      ...(outer === "Filter"
        ? {}
        : {
            fields: {
              kind: "literal",
              value: relationship ? [] : FIELDS,
            } satisfies TemplateFillValue,
            ...dateTimeFill,
          }),
      ...(relationship
        ? {
            relationship: { kind: "literal", value: true } as TemplateFillValue,
            relationshipField: { kind: "field-path", path: ["projectId"] } as TemplateFillValue,
          }
        : {}),
      content: { kind: "child-template", ...content },
    },
  );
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
                  'import { collection } from "karst/db"; export const Projects = collection("projects", { title: {type:"text",required:true}, status: { type: "enum", values: ["active", "archived"], required: true }, due: { type: "date" }, points: { type: "number" } }); export const Tasks = collection("tasks", { label: { type: "text", required: true }, project: { type: "relationship", collection: "projects", required: true } });',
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
    { programId: "bulk", files: [{ path: MAIN, source }], selector: SELECTOR },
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
            "export const update = 1; export const updateMany = 1; export const removeMany = 1; export const find = 1;",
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
it.each(["RecordList", "DataSource"] as const)(
  "Filter reruns %s with each typed query and clears back to every record",
  async (view) => {
    const store = installClientExecution();
    const installed = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: Object.freeze({ ...solidWeb, ...solid }),
      ecosystem: templateEcosystem(
        PROGRAM_CLIENT_ECOSYSTEM_ID,
        Object.freeze({
          ...textField,
          ...dataTable,
          ...actionMenu,
          ...recordCards,
          ...recordListView,
          ...recordValue,
          ...recordRoutes,
          ...toast,
          ...loadingState,
          ...errorState,
          ...emptyState,
          ...button,
          ...callout,
          ...filterBar,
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
    const calls: ProgramClientCrossHostCall[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const host = document.body.appendChild(document.createElement("main"));
    const records = [
      { id: "first", title: "First", status: "active" },
      { id: "second", title: "Second", status: "archived" },
    ];
    const result = await mountProgramClient(await envelope(source(view)), {
      image,
      container: host,
      owner: templateRouterOwner(),
      dispatch: {
        dispatch: async (call) => {
          calls.push(call);
          return loaded(
            view,
            records.filter((row) => row.title.includes(String(call.args[0]))),
            call.args,
            records,
          );
        },
      },
      onFailure: (failure) => failures.push(failure),
    });
    if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    try {
      await until(() => expect(host.textContent).toContain("Second"));
      expect(calls.map((call) => call.args)).toEqual([["", {}]]);
      const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
      input.value = "First";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await until(() =>
        expect(calls.map((call) => call.args)).toEqual([
          ["", {}],
          ["First", {}],
        ]),
      );
      await until(() => {
        expect(host.textContent).toContain("First");
        expect(host.textContent).not.toContain("Second");
      });
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      // Cleared back to the first arguments, the list reads the Router query's cached first load.
      await until(() => expect(host.textContent).toContain("Second"));
      expect(calls.map((call) => call.args)).toEqual([
        ["", {}],
        ["First", {}],
      ]);
      expect(failures).toEqual([]);
    } finally {
      result.mount.dispose();
      store.dispose();
      flush();
      document.body.replaceChildren();
    }
  },
);

type Where = {
  readonly and?: readonly Readonly<Record<string, Readonly<Record<string, unknown>>>>[];
};
const bounds = (where: Where): Readonly<Record<string, unknown>> | undefined =>
  where.and?.find((entry) => entry.due !== undefined)?.due;
it.each([
  ["RecordList", false],
  ["RecordList", true],
  ["DataSource", false],
  ["DataSource", true],
] as const)(
  "FieldFilter reloads %s once per pick with FilterBar's where, Date bounds crossing the codec (dateTime %s)",
  async (view, dateTime) => {
    // West of UTC local and UTC midnight differ, so the bounds show which day form the fill chose.
    const priorZone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    onTestFinished(() => {
      if (priorZone === undefined) delete process.env.TZ;
      else process.env.TZ = priorZone;
    });
    const store = installClientExecution();
    const installed = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: Object.freeze({ ...solidWeb, ...solid }),
      ecosystem: templateEcosystem(
        PROGRAM_CLIENT_ECOSYSTEM_ID,
        Object.freeze({
          ...textField,
          ...dataTable,
          ...actionMenu,
          ...recordCards,
          ...recordListView,
          ...recordValue,
          ...recordRoutes,
          ...toast,
          ...loadingState,
          ...errorState,
          ...emptyState,
          ...button,
          ...callout,
          ...filterBar,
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
    const calls: (readonly unknown[])[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const host = document.body.appendChild(document.createElement("main"));
    const records = [
      { id: "first", title: "First", status: "active" },
      { id: "second", title: "Second", status: "archived" },
    ];
    const result = await mountProgramClient(
      await envelope(source(view, "FieldFilter", false, dateTime)),
      {
        image,
        container: host,
        owner: templateRouterOwner(),
        dispatch: {
          dispatch: async (call) => {
            // The browser shell's own call codec: the server receives what decodes here.
            const encoded = encodeTransportTuple(call.args);
            if (!encoded.ok) throw new Error(JSON.stringify(encoded.failure));
            const decoded = decodeTransportTuple(encoded.encoded);
            if (!decoded.ok) throw new Error(JSON.stringify(decoded));
            const args = decoded.value as readonly unknown[];
            calls.push(args);
            const status = (args[1] as Where).and?.find((entry) => entry.status !== undefined)
              ?.status?.in as readonly string[] | undefined;
            return loaded(
              view,
              records.filter((row) => status === undefined || status.includes(row.status)),
              args,
              records,
            );
          },
        },
        onFailure: (failure) => failures.push(failure),
      },
    );
    if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    const field = (name: string) =>
      host.querySelector<HTMLElement>(`[data-filter-field="${name}"]`)!;
    try {
      await until(() => expect(host.textContent).toContain("Second"));
      expect(calls).toEqual([["", {}]]);
      [...field("status").querySelectorAll("button")]
        .find((button) => button.textContent === "archived")!
        .click();
      await until(() => {
        expect(host.textContent).toContain("Second");
        expect(host.textContent).not.toContain("First");
      });
      expect(calls).toEqual([
        ["", {}],
        ["", { and: [{ status: { in: ["archived"] } }] }],
      ]);
      // A URL with the same picks and a value the bar cannot take is the same where: no reload.
      expect(templateRouterHistory.get()).toBe("/?status=archived");
      templateRouterHistory.set({ value: "/?status=archived&status=lost", replace: true });
      flush();
      await new Promise((settled) => setTimeout(settled, 20));
      flush();
      expect(calls).toHaveLength(2);
      // While the bar filters, RecordList's toolbar counts the shown rows against every record.
      if (view === "RecordList") expect(host.textContent).toContain("1 of 2");
      // The date filter is a chip whose popover holds the From and To DatePickers; a day picked
      // in a calendar is one pick.
      field("due").click();
      // A day starts at its stored form, UTC midnight, or for a dateTime field at local midnight.
      const dayStart = (year: number, month: number, day: number): Date =>
        dateTime ? new Date(year, month - 1, day) : new Date(Date.UTC(year, month - 1, day));
      const pickDay = async (
        bound: "From" | "To",
        index: number,
      ): Promise<readonly [number, number, number]> => {
        await until(() =>
          expect(
            document.querySelector(`button[aria-label="Open ${bound} calendar"]`),
          ).not.toBeNull(),
        );
        document.querySelector<HTMLElement>(`button[aria-label="Open ${bound} calendar"]`)!.click();
        const days = () => [
          ...document.querySelectorAll<HTMLElement>(
            '[role="gridcell"] > [role="button"]:not([data-disabled]):not([data-outside-month])',
          ),
        ];
        await until(() => expect(days().length).toBeGreaterThan(index));
        const cell = days()[index]!;
        const [year, month, day] = cell.getAttribute("data-value")!.split("-").map(Number);
        cell.click();
        // The calendar closes on its pick.
        await until(() => expect(days()).toHaveLength(0));
        return [year!, month!, day!];
      };
      const [fromYear, fromMonth, fromDay] = await pickDay("From", 0);
      const from = dayStart(fromYear, fromMonth, fromDay);
      await until(() => expect(calls).toHaveLength(3));
      const [toYear, toMonth, toDay] = await pickDay("To", 6);
      await until(() => expect(calls).toHaveLength(4));
      const range = bounds(calls[3]![1] as Where)!;
      expect(range.greater_than_equal).toBeInstanceOf(Date);
      expect(range.less_than).toBeInstanceOf(Date);
      expect(range).toEqual({
        greater_than_equal: from,
        less_than: dayStart(toYear, toMonth, toDay + 1),
      });
      expect(bounds(calls[2]![1] as Where)).toEqual({ greater_than_equal: from });
      expect(failures).toEqual([]);
    } finally {
      result.mount.dispose();
      store.dispose();
      flush();
      document.body.replaceChildren();
    }
  },
);

it.each(["RecordList", "DataSource"] as const)(
  "number Min and Max filters cross the codec as finite numbers and narrow %s rows (RecordList's own, DataSource's under FieldFilter)",
  async (view) => {
    const store = installClientExecution();
    const installed = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: Object.freeze({ ...solidWeb, ...solid }),
      ecosystem: templateEcosystem(
        PROGRAM_CLIENT_ECOSYSTEM_ID,
        Object.freeze({
          ...textField,
          ...dataTable,
          ...actionMenu,
          ...recordCards,
          ...recordListView,
          ...recordValue,
          ...recordRoutes,
          ...toast,
          ...loadingState,
          ...errorState,
          ...emptyState,
          ...button,
          ...callout,
          ...filterBar,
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
    const calls: (readonly unknown[])[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const host = document.body.appendChild(document.createElement("main"));
    const records = [
      { id: "low", title: "Low", status: "active", points: 2 },
      { id: "mid", title: "Mid", status: "active", points: 5 },
      { id: "high", title: "High", status: "active", points: 9 },
    ];
    const result = await mountProgramClient(await envelope(source(view, "FieldFilter")), {
      image,
      container: host,
      owner: templateRouterOwner(),
      dispatch: {
        dispatch: async (call) => {
          const encoded = encodeTransportTuple(call.args);
          if (!encoded.ok) throw new Error(JSON.stringify(encoded.failure));
          const decoded = decodeTransportTuple(encoded.encoded);
          if (!decoded.ok) throw new Error(JSON.stringify(decoded));
          const args = decoded.value as readonly unknown[];
          calls.push(args);
          const range = (args[1] as Where).and?.find((entry) => entry.points !== undefined)?.points;
          return loaded(
            view,
            records.filter(
              (row) =>
                (range?.greater_than_equal === undefined ||
                  row.points >= (range.greater_than_equal as number)) &&
                (range?.less_than_equal === undefined ||
                  row.points <= (range.less_than_equal as number)),
            ),
            args,
            records,
          );
        },
      },
      onFailure: (failure) => failures.push(failure),
    });
    if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    const typeBound = async (label: "Min" | "Max", value: string) => {
      if (document.querySelector('[data-filter-panel="points"]') === null) {
        host.querySelector<HTMLElement>('[data-filter-field="points"]')!.click();
        await until(() =>
          expect(document.querySelector('[data-filter-panel="points"] label')).not.toBeNull(),
        );
      }
      const name = [
        ...document.querySelectorAll<HTMLElement>('[data-filter-panel="points"] label'),
      ].find((candidate) => candidate.textContent === label)!;
      const input = document.getElementById(name.getAttribute("for")!) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await until(() => undefined);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    try {
      await until(() => expect(host.textContent).toContain("High"));
      // The first bar takes no focus.
      expect(document.activeElement).toBe(document.body);
      await typeBound("Min", "3");
      await until(() => expect(calls).toHaveLength(2));
      await typeBound("Max", "6");
      await until(() => expect(calls).toHaveLength(3));
      await until(() => {
        expect(host.textContent).toContain("Mid");
        expect(host.textContent).not.toContain("Low");
        expect(host.textContent).not.toContain("High");
      });
      expect(calls[1]).toEqual(["", { and: [{ points: { greater_than_equal: 3 } }] }]);
      expect(calls[2]).toEqual([
        "",
        { and: [{ points: { greater_than_equal: 3, less_than_equal: 6 } }] },
      ]);
      if (view === "RecordList") {
        // A filter that leaves no rows says so and offers Clear filters, which makes the bar again
        // with nothing picked.
        await typeBound("Min", "7");
        await until(() => expect(calls).toHaveLength(4));
        const clear = () =>
          [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear filters");
        await until(() => expect(host.textContent).toContain("No record matches the filters."));
        clear()!.focus();
        clear()!.click();
        await until(() => expect(host.textContent).toContain("Low"));
        // Clear filters goes with the empty state; focus moves to the new bar's first control.
        await until(() =>
          expect(document.activeElement).toBe(
            host.querySelector('[data-filter-field="status"] button'),
          ),
        );
        // Unfiltered again: the first load's rows ({} is cached, so no new call).
        expect(host.textContent).toContain("Mid");
        expect(host.textContent).toContain("High");
        expect(host.querySelector('[data-filter-field="points"]')!.textContent).toBe("Points");
      }
      expect(failures).toEqual([]);
    } finally {
      result.mount.dispose();
      store.dispose();
      flush();
      document.body.replaceChildren();
    }
  },
);

const scopeOf = (name: string): TemplateFillValue => scope(name);
/** DataSource over projects whose one view is RowsChart, under FieldFilter or inside Conditional. */
function chartSource(layout: "FieldFilter" | "Conditional", aggregate?: string): string {
  const collection = { kind: "literal", value: "projects" } as const;
  const chart = (groupField: string, bucket?: string) => ({
    table: table("rows-chart", "RowsChart"),
    fills: {
      collection,
      rows: scopeOf("rows"),
      groupField: { kind: "field-path", path: [groupField] },
      label: { kind: "literal", value: "Projects" },
      kind: { kind: "literal", value: "bar" },
      ...(bucket === undefined ? {} : { bucket: { kind: "literal", value: bucket } }),
      ...(aggregate === undefined
        ? {}
        : {
            valueField: { kind: "field-path", path: ["points"] },
            aggregate: { kind: "literal", value: aggregate },
          }),
    } as Readonly<Record<string, TemplateFillValue>>,
  });
  const dataSource = (
    fills: Readonly<Record<string, TemplateFillValue>>,
    view: { table: TemplateSlotTable; fills: Readonly<Record<string, TemplateFillValue>> },
  ) => ({
    table: table("data-source", "DataSource"),
    fills: {
      collection,
      ...fills,
      views: { kind: "child-list", items: [view] } as TemplateFillValue,
    },
  });
  if (layout === "FieldFilter") {
    return placed(table("field-filter", "FieldFilter"), {
      collection,
      fields: { kind: "literal", value: FIELDS },
      content: {
        kind: "child-template",
        ...dataSource({ filters: scopeOf("filters") }, chart("status")),
      },
    });
  }
  const source = dataSource(
    {},
    {
      table: table("conditional", "Conditional"),
      fills: {
        when: scopeOf("rows"),
        content: { kind: "child-template", ...chart("due", "week") },
      },
    },
  );
  return placed(source.table, source.fills);
}
async function mountChart(
  layout: "FieldFilter" | "Conditional",
  records: readonly Readonly<Record<string, unknown>>[],
  calls: (readonly unknown[])[],
  aggregate?: string,
) {
  const store = installClientExecution();
  const installed = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: Object.freeze({ ...solidWeb, ...solid }),
    ecosystem: templateEcosystem(
      PROGRAM_CLIENT_ECOSYSTEM_ID,
      Object.freeze({
        ...toast,
        ...loadingState,
        ...errorState,
        ...emptyState,
        ...button,
        ...callout,
        ...filterBar,
        ...charts,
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
  const failures: ClientInterpreterFailure[] = [];
  const host = document.body.appendChild(document.createElement("main"));
  const result = await mountProgramClient(await envelope(chartSource(layout, aggregate)), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: {
      dispatch: async (call) => {
        const encoded = encodeTransportTuple(call.args);
        if (!encoded.ok) throw new Error(JSON.stringify(encoded.failure));
        const decoded = decodeTransportTuple(encoded.encoded);
        if (!decoded.ok) throw new Error(JSON.stringify(decoded));
        const args = decoded.value as readonly unknown[];
        calls.push(args);
        const status = (args[1] as Where).and?.find((entry) => entry.status !== undefined)?.status
          ?.in as readonly string[] | undefined;
        return records.filter(
          (row) => status === undefined || status.includes(row.status as string),
        );
      },
    },
    onFailure: (failure) => failures.push(failure),
  });
  if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
  const close = () => {
    result.mount.dispose();
    store.dispose();
    flush();
    document.body.replaceChildren();
    drawn.splice(0);
  };
  return { host, failures, close };
}
const until = (check: () => void) =>
  vi.waitFor(() => {
    flush();
    check();
  });
const lastChart = () =>
  drawn.at(-1)?.data as { labels: string[]; datasets: { data: number[] }[] } | undefined;

it("RowsChart under DataSource counts its client rows and follows FieldFilter", async () => {
  const calls: (readonly unknown[])[] = [];
  const records = [
    { id: "a", title: "A", status: "active" },
    { id: "b", title: "B", status: "archived" },
    { id: "c", title: "C", status: "active" },
  ];
  const { host, failures, close } = await mountChart("FieldFilter", records, calls);
  try {
    await until(() =>
      expect(lastChart()).toMatchObject({
        labels: ["active", "archived"],
        datasets: [{ label: "Projects", data: [2, 1] }],
      }),
    );
    [...host.querySelector<HTMLElement>('[data-filter-field="status"]')!.querySelectorAll("button")]
      .find((button) => button.textContent === "archived")!
      .click();
    await until(() =>
      expect(lastChart()).toMatchObject({ labels: ["archived"], datasets: [{ data: [1] }] }),
    );
    expect(calls).toEqual([
      ["", {}],
      ["", { and: [{ status: { in: ["archived"] } }] }],
    ]);
    expect(failures).toEqual([]);
  } finally {
    close();
  }
});

it("RowsChart averages DataSource rows with nulls skipped and an all-null group drawn as a gap", async () => {
  const records = [
    { id: "a", status: "active", points: 2 },
    { id: "b", status: "active", points: null },
    { id: "c", status: "active", points: 8 },
    { id: "d", status: "archived", points: null },
  ];
  const { failures, close } = await mountChart("FieldFilter", records, [], "average");
  try {
    await until(() =>
      expect(lastChart()).toMatchObject({
        labels: ["active", "archived"],
        datasets: [{ data: [5, null] }],
      }),
    );
    expect(failures).toEqual([]);
  } finally {
    close();
  }
});

it("RowsChart under Conditional renders weekly buckets of client rows in the viewer's zone", async () => {
  // Local components: Monday 5 and Sunday 11 January share the week of the 5th; Monday 12 starts the next.
  const records = [
    { id: "a", title: "A", status: "active", due: new Date(2026, 0, 11, 22) },
    { id: "b", title: "B", status: "active", due: null },
    { id: "c", title: "C", status: "active", due: new Date(2026, 0, 12, 1) },
    { id: "d", title: "D", status: "active", due: new Date(2026, 0, 5, 10) },
  ];
  const { failures, close } = await mountChart("Conditional", records, []);
  try {
    await until(() =>
      expect(lastChart()).toMatchObject({
        labels: ["2026-01-05", "2026-01-12", "(null)"],
        datasets: [{ data: [2, 1, 1] }],
      }),
    );
    expect(failures).toEqual([]);
  } finally {
    close();
  }
});

// An engine may report a zone its own formatter refuses: Chrome under TZ=JST-9 or TZ="" says
// "Etc/Unknown", Node under a POSIX TZ says nothing. The chart still draws, labelling in UTC.
it.each([
  ["Etc/Unknown", "FieldFilter"],
  ["Etc/Unknown", "Conditional"],
  [undefined, "FieldFilter"],
  [undefined, "Conditional"],
] as const)(
  "RowsChart draws when the engine reports the zone %s, labelling dates in UTC (%s)",
  async (timeZone, layout) => {
    const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...resolved.call(this), timeZone } as Intl.ResolvedDateTimeFormatOptions;
      });
    // Sunday 11 January 23:30 UTC is Monday the 12th east of UTC; UTC keeps it in the week of the 5th.
    const records = [
      { id: "a", title: "A", status: "active", due: new Date(Date.UTC(2026, 0, 11, 23, 30)) },
      { id: "b", title: "B", status: "archived", due: null },
      { id: "c", title: "C", status: "active", due: new Date(Date.UTC(2026, 0, 12, 1)) },
    ];
    try {
      const { failures, close } = await mountChart(layout, records, []);
      try {
        await until(() =>
          expect(lastChart()).toMatchObject(
            layout === "FieldFilter"
              ? { labels: ["active", "archived"], datasets: [{ data: [2, 1] }] }
              : { labels: ["2026-01-05", "2026-01-12", "(null)"], datasets: [{ data: [1, 1, 1] }] },
          ),
        );
        expect(failures).toEqual([]);
      } finally {
        close();
      }
    } finally {
      spy.mockRestore();
    }
  },
);

it("RowsTimeline under DataSource lists the client rows by date, oldest first, undated last", async () => {
  const collection = { kind: "literal", value: "projects" } as const;
  const timeline = {
    table: table("rows-timeline", "RowsTimeline"),
    fills: {
      collection,
      rows: scopeOf("rows"),
      dateField: { kind: "field-path", path: ["due"] },
      titleField: { kind: "field-path", path: ["title"] },
      descriptionField: { kind: "field-path", path: ["status"] },
      order: { kind: "literal", value: "oldest" },
    } as Readonly<Record<string, TemplateFillValue>>,
  };
  const store = installClientExecution();
  const installed = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: Object.freeze({ ...solidWeb, ...solid }),
    ecosystem: templateEcosystem(
      PROGRAM_CLIENT_ECOSYSTEM_ID,
      Object.freeze({
        ...toast,
        ...loadingState,
        ...errorState,
        ...emptyState,
        ...button,
        ...callout,
        ...recordTimeline,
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
  const failures: ClientInterpreterFailure[] = [];
  const host = document.body.appendChild(document.createElement("main"));
  const records = [
    { id: "a", title: "Later", status: "active", due: new Date("2026-10-06T00:00:00Z") },
    { id: "b", title: "Undated", status: "archived", due: null },
    // A column of picked days: every date is UTC midnight (a column decides date-only once).
    { id: "c", title: "Earlier", status: "archived", due: new Date("2026-10-01T00:00:00Z") },
  ];
  const result = await mountProgramClient(
    await envelope(
      placed(table("data-source", "DataSource"), {
        collection,
        views: { kind: "child-list", items: [timeline] },
      }),
    ),
    {
      image,
      container: host,
      owner: templateRouterOwner(),
      dispatch: {
        dispatch: async (call) => {
          const encoded = encodeTransportTuple(call.args);
          if (!encoded.ok) throw new Error(JSON.stringify(encoded.failure));
          const decoded = decodeTransportTuple(encoded.encoded);
          if (!decoded.ok) throw new Error(JSON.stringify(decoded));
          return records;
        },
      },
      onFailure: (failure) => failures.push(failure),
    },
  );
  if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
  try {
    await until(() =>
      expect([...host.querySelectorAll("li")].map((item) => item.dataset.rowId)).toEqual([
        "c",
        "a",
        "b",
      ]),
    );
    const item = (id: string) => host.querySelector<HTMLElement>(`li[data-row-id="${id}"]`)!;
    // A date-only value is its day heading's day and shows no time of its own.
    expect(item("a").querySelector("time")).toBeNull();
    expect(
      item("a")
        .closest("ol")
        ?.previousElementSibling?.querySelector("time")
        ?.getAttribute("datetime"),
    ).toBe("2026-10-06");
    expect(item("c").textContent).toContain("Earlier");
    expect(item("c").querySelector("p")?.textContent).toBe("archived");
    expect(item("b").querySelector("time")).toBeNull();
    expect(failures).toEqual([]);
  } finally {
    result.mount.dispose();
    store.dispose();
    flush();
    document.body.replaceChildren();
  }
});

/** DataSource over projects whose one view is RowsEach, each row showing FieldValue and InlineEditField. */
function eachSource(): string {
  const collection = { kind: "literal", value: "projects" } as const;
  const title = { kind: "field-path", path: ["title"] } as const;
  const each = {
    table: table("rows-each", "RowsEach"),
    fills: {
      collection,
      rows: scopeOf("rows"),
      layout: { kind: "literal", value: "stack" },
      emptyText: { kind: "literal", value: "No projects yet" },
      content: {
        kind: "child-list",
        items: [
          {
            table: table("field-value", "FieldValue"),
            fills: {
              collection,
              record: scopeOf("record"),
              field: { kind: "field-path", path: ["status"] },
              label: { kind: "literal", value: "Status" },
            },
          },
          {
            table: table("inline-edit-field", "InlineEditField"),
            fills: {
              collection,
              id: scopeOf("id"),
              record: scopeOf("record"),
              field: title,
              input: {
                kind: "literal",
                value: { name: "title", label: "Title", input: "text", required: true },
              },
            },
          },
        ],
      },
    } as Readonly<Record<string, TemplateFillValue>>,
  };
  return placed(table("data-source", "DataSource"), {
    collection,
    views: { kind: "child-list", items: [each] },
  });
}
async function mountEach(
  records: Readonly<Record<string, unknown>>[],
  calls: (readonly unknown[])[],
) {
  const store = installClientExecution();
  const installed = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: Object.freeze({ ...solidWeb, ...solid }),
    ecosystem: templateEcosystem(
      PROGRAM_CLIENT_ECOSYSTEM_ID,
      Object.freeze({
        ...toast,
        ...loadingState,
        ...errorState,
        ...emptyState,
        ...button,
        ...callout,
        ...inlineField,
        ...recordValue,
        ...recordRoutes,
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
  const failures: ClientInterpreterFailure[] = [];
  const host = document.body.appendChild(document.createElement("main"));
  const result = await mountProgramClient(await envelope(eachSource()), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: {
      dispatch: async (call) => {
        calls.push(call.args);
        // find(search, filters) or update(id, value): each reload returns fresh row objects, sorted by title.
        if (typeof call.args[1] === "object")
          return records
            .map((row) => ({ ...row }))
            .sort((left, right) => String(left.title).localeCompare(String(right.title)));
        const row = records.find((candidate) => candidate.id === call.args[0])!;
        records.splice(records.indexOf(row), 1, { ...row, title: call.args[1] });
        return undefined;
      },
    },
    onFailure: (failure) => failures.push(failure),
  });
  if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
  const close = () => {
    result.mount.dispose();
    store.dispose();
    flush();
    document.body.replaceChildren();
  };
  return { host, failures, close };
}
const buttonNamed = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );

it("RowsEach repeats FieldValue and InlineEditField per row; a revalidation after an edit reloads DataSource and the row keeps its DOM node as it moves", async () => {
  const calls: (readonly unknown[])[] = [];
  const records = [
    { id: "first", title: "First", status: "active" },
    { id: "second", title: "Second", status: "archived" },
  ];
  const { host, failures, close } = await mountEach(records, calls);
  try {
    await until(() => expect(host.textContent).toContain("TitleSecond"));
    const list = host.querySelector<HTMLElement>('[data-layout="stack"]')!;
    expect(list.dataset.collection).toBe("projects");
    expect([...list.children].map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Status\s*active\s*Title\s*First/u),
      expect.stringMatching(/^Status\s*archived\s*Title\s*Second/u),
    ]);
    const [first, second] = [...list.children];
    first!.querySelector<HTMLButtonElement>('button[aria-label="Edit Title"]')!.click();
    flush();
    const input = list.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = "Zed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    // Save writes at once, without a confirmation dialog.
    buttonNamed("Save")!.click();
    await until(() => expect(calls).toHaveLength(2));
    // A program gets no live refresh: the rows reload when their query revalidates (its poll).
    expect(list.textContent).not.toContain("TitleZed");
    revalidate();
    await until(() => expect(list.textContent).toContain("TitleZed"));
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(calls).toEqual([
      ["", {}],
      ["first", "Zed"],
      ["", {}],
    ]);
    // Keyed by id: the edited row moves after Second with its node, not re-created or re-filled by index.
    expect([...list.children]).toHaveLength(2);
    expect(list.children[0]).toBe(second);
    expect(list.children[1]).toBe(first);
    expect(first!.textContent).toMatch(/^Status\s*active\s*Title\s*Zed/u);
    expect(failures).toEqual([]);
  } finally {
    close();
  }
});

it("RowsEach shows emptyText when DataSource has no rows", async () => {
  const { host, failures, close } = await mountEach([], []);
  try {
    await until(() =>
      expect(host.querySelector('[data-layout="stack"]')?.textContent).toBe("No projects yet"),
    );
    expect(failures).toEqual([]);
  } finally {
    close();
  }
});

it.each(["RecordList", "DataSource"] as const)(
  "relationship FieldFilter reloads %s with selected IDs and clears",
  async (view) => {
    const store = installClientExecution();
    const installed = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: Object.freeze({ ...solidWeb, ...solid }),
      ecosystem: templateEcosystem(
        PROGRAM_CLIENT_ECOSYSTEM_ID,
        Object.freeze({
          ...dataTable,
          ...actionMenu,
          ...recordCards,
          ...recordListView,
          ...recordValue,
          ...recordRoutes,
          ...toast,
          ...loadingState,
          ...errorState,
          ...emptyState,
          ...button,
          ...callout,
          ...filterBar,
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
    const queries: unknown[] = [];
    const load = relationshipLoader("field-filter", async (query) => {
      queries.push(query);
      return Array.from({ length: 500 }, (_, index) => ({
        value: `p${index}`,
        label: `Project ${index}`,
      }));
    });
    const calls: (readonly unknown[])[] = [];
    const failures: ClientInterpreterFailure[] = [];
    const host = document.body.appendChild(document.createElement("main"));
    const records = [
      { id: "first", label: "First", projectId: "p0" },
      { id: "second", label: "Second", projectId: "p1" },
    ];
    const result = await mountProgramClient(await envelope(source(view, "FieldFilter", true)), {
      image,
      container: host,
      owner: templateRouterOwner(),
      dispatch: {
        dispatch: async (call) => {
          // The option loader: FieldFilter's takes no argument, RecordList's the field's name.
          if (call.args.length < 2) return await load();
          calls.push(call.args);
          const ids = (call.args[1] as Where).and?.find((entry) => entry.projectId !== undefined)
            ?.projectId?.in as readonly string[] | undefined;
          return loaded(
            view,
            records.filter((row) => ids === undefined || ids.includes(row.projectId)),
            call.args,
            records,
          );
        },
      },
      onFailure: (failure) => failures.push(failure),
    });
    if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
    const until = (check: () => void) =>
      vi.waitFor(() => {
        flush();
        check();
      });
    const field = () => host.querySelector<HTMLElement>('[data-filter-field="projectId"]')!;
    // The relationship filter is a chip whose popover lists the options.
    const panel = () => document.querySelector<HTMLElement>('[data-filter-panel="projectId"]');
    const pick = (label: string) =>
      [...(label === "Clear" ? host : panel()!).querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent?.trim() === label)!
        .click();
    try {
      await until(() => expect(field().tagName).toBe("BUTTON"));
      field().click();
      await until(() => expect(panel()?.querySelectorAll("button")).toHaveLength(500));
      await until(() => expect(host.textContent).toContain("Second"));
      pick("Project 0");
      await until(() =>
        expect(calls.at(-1)).toEqual(["", { and: [{ projectId: { in: ["p0"] } }] }]),
      );
      await until(() => expect(host.querySelector("table")?.textContent).not.toContain("Second"));
      pick("Project 1");
      await until(() =>
        expect(calls.at(-1)).toEqual(["", { and: [{ projectId: { in: ["p0", "p1"] } }] }]),
      );
      pick("Clear");
      // Cleared back to the first arguments, the list reads the Router query's cached first load.
      await until(() => expect(host.querySelector("table")?.textContent).toContain("Second"));
      expect(calls.map((args) => args[1])).toEqual([
        {},
        { and: [{ projectId: { in: ["p0"] } }] },
        { and: [{ projectId: { in: ["p0", "p1"] } }] },
      ]);
      expect(queries).toEqual([{ collection: "tasks", field: "projectId" }]);
      expect(failures).toEqual([]);
    } finally {
      result.mount.dispose();
      store.dispose();
      flush();
      document.body.replaceChildren();
    }
  },
);

it.each(["KST_RELATIONSHIP_OPTIONS_TOO_MANY", "failed"] as const)(
  "relationship FieldFilter renders a failed state without options for %s",
  async (failure) => {
    const store = installClientExecution();
    const installed = {
      releaseImageId: IMAGE,
      installation: store,
      revealGeneration: 0,
      libraryId: PROGRAM_CLIENT_LIBRARY_ID,
      library: Object.freeze({ ...solidWeb, ...solid }),
      ecosystem: templateEcosystem(
        PROGRAM_CLIENT_ECOSYSTEM_ID,
        Object.freeze({
          ...dataTable,
          ...actionMenu,
          ...toast,
          ...loadingState,
          ...errorState,
          ...emptyState,
          ...button,
          ...callout,
          ...filterBar,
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
    const load = relationshipLoader("field-filter", async () => {
      throw failure === "failed"
        ? new Error("Options are unavailable")
        : Object.assign(
            new Error(
              "KST_RELATIONSHIP_OPTIONS_TOO_MANY: More than 500 relationship options; narrow the list or use another filter.",
            ),
            { code: "KST_RELATIONSHIP_OPTIONS_TOO_MANY" },
          );
    });
    const host = document.body.appendChild(document.createElement("main"));
    const result = await mountProgramClient(
      await envelope(source("DataSource", "FieldFilter", true)),
      {
        image,
        container: host,
        owner: templateRouterOwner(),
        dispatch: { dispatch: async (call) => (call.args.length === 0 ? await load() : []) },
        onFailure: () => undefined,
      },
    );
    if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
    try {
      await vi.waitFor(() => {
        flush();
        // The catalog's ErrorState: no code and no loader message, only Try again.
        expect(host.querySelector('[role="alert"]')?.textContent).toBe(
          "Something went wrong.Try again",
        );
      });
      expect(host.textContent).not.toContain("KST_");
      expect(
        [
          ...(host.querySelector('[data-filter-field="projectId"]')?.querySelectorAll("button") ??
            []),
        ].map((button) => button.textContent),
      ).toEqual(["Try again"]);
    } finally {
      result.mount.dispose();
      store.dispose();
      flush();
      document.body.replaceChildren();
    }
  },
);
