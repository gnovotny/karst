// @vitest-environment jsdom
import {
  TEMPLATE_DEPENDENCIES,
  templateClientEcosystem,
  templateEcosystem,
  templateRouterOwner,
} from "./fixtures/installed-ecosystem";
/** Bulk templates through production program assembly and the real confirming catalog action. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  fillTemplate,
  placeFilledTemplate,
  prepareTemplate,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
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
import * as confirmedAction from "../../../catalog/src/solid/composite/confirmed-action";
import * as actionMenu from "../../../catalog/src/solid/composite/action-menu";
import * as filterBar from "../../../catalog/src/solid/composite/filter-bar";
import * as dataTable from "../../../catalog/src/solid/composite/data-table";
import * as recordCards from "../../../catalog/src/solid/composite/record-cards";
import * as recordListView from "../../../catalog/src/solid/composite/record-list-view";
import * as recordValue from "../../../catalog/src/solid/composite/record-value";
import * as recordRoutes from "../../../catalog/src/solid/record-routes";
import * as toast from "../../../catalog/src/solid/ui/toast";
import * as callout from "../../../catalog/src/solid/ui/callout";
import * as loadingState from "../../../catalog/src/solid/composite/loading-state";
import * as emptyState from "../../../catalog/src/solid/composite/empty-state";
import * as button from "../../../catalog/src/solid/ui/button";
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
let restore: () => void;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore());
const scope = (name: string): TemplateFillValue => ({ kind: "scope-binding", name });
function source(list = false): string {
  const sources = ["bulk-remove", "bulk-set-field", "record-list"].map((name) => ({
    path: `templates/${name}.tsx`,
    source: readFileSync(
      resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`),
      "utf8",
    ),
  }));
  sources.push({
    path: "templates/fixture.tsx",
    source: `import { createSignal } from "solid-js";
import { hole } from "karst/templates";
export function BulkFixture() {
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const selectedIds: () => readonly string[] = selected;
  return <main><button id="select" onClick={() => setSelected(["first", "second"])}>Select two</button><button id="select-one" onClick={() => setSelected(["second"])}>Select one</button>{hole<JSX.Element[]>("actions")}</main>;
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
  const fills = {
    collection: { kind: "literal", value: "projects" } as const,
    selectedIds: scope("selectedIds"),
  };
  const filled = fillTemplate(
    list ? table("record-list", "RecordList") : table("fixture", "BulkFixture"),
    list
      ? {
          collection: fills.collection,
          titleField: { kind: "field-path", path: ["title"] },
          detailField: { kind: "field-path", path: ["status"] },
          sortDescending: { kind: "literal", value: false },
          presentation: { kind: "literal", value: "table" },
          bulkAction: {
            kind: "child-template",
            table: table("bulk-remove", "BulkRemoveAction"),
            fills,
          },
        }
      : {
          actions: {
            kind: "child-list",
            items: [
              { table: table("bulk-remove", "BulkRemoveAction"), fills },
              {
                table: table("bulk-set-field", "BulkSetFieldAction"),
                fills: {
                  ...fills,
                  field: { kind: "field-path", path: ["status"] },
                  value: { kind: "literal", value: "archived" },
                },
              },
            ],
          },
        },
    {
      program: null,
      instanceKey: "bulk",
      name: "Main",
      modules: files,
      profile: "relaxed",
      specialization: ({ slot }) =>
        slot !== "value"
          ? undefined
          : {
              ok: true,
              fact: {
                kind: "candidates",
                candidates: ["archived"],
                type: { kind: "literal-union", values: ["archived"] },
              },
            },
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
                  'import { collection } from "karst/db"; export const Projects = collection("projects", { title: {type:"text",required:true}, status: { type: "enum", values: ["active", "archived"], required: true } });',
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
            "export const updateMany = 1; export const removeMany = 1; export const find = 1;",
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
it("shows the current selected count, cancels without invoking, and confirms each bulk action with selected ids", async () => {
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
        ...confirmedAction,
        ...toast,
        ...loadingState,
        ...emptyState,
        ...button,
        ...callout,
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
  const result = await mountProgramClient(await envelope(source()), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: {
      dispatch: async (call) => {
        calls.push(call);
        return { count: 2 };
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
  const press = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === label)!
      .click();
  const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]")!;
  try {
    press(host, "Delete selected");
    await until(() => expect(dialog().textContent).toContain("Delete 0 records from projects"));
    press(dialog(), "Cancel");
    await until(() => expect(dialog()).toBeNull());
    host.querySelector<HTMLButtonElement>("#select")!.click();
    press(host, "Delete selected");
    await until(() => expect(dialog().textContent).toContain("Delete 2 records from projects"));
    press(dialog(), "Cancel");
    await until(() => expect(dialog()).toBeNull());
    expect(calls).toEqual([]);
    for (const label of ["Delete selected", 'Set selected status to "archived"']) {
      press(host, label);
      await until(() => expect(dialog().textContent).toContain("2 records"));
      press(dialog(), label);
      await until(() => expect(dialog()).toBeNull());
    }
    expect(calls.map((call) => call.args)).toEqual([[["first", "second"]], [["first", "second"]]]);
    press(host, "Delete selected");
    await until(() => expect(dialog().textContent).toContain("Delete 2 records"));
    host.querySelector<HTMLButtonElement>("#select-one")!.click();
    await until(() => expect(dialog().textContent).toContain("Delete 1 records"));
    press(dialog(), "Delete selected");
    await until(() => expect(dialog()).toBeNull());
    expect(calls.at(-1)!.args).toEqual([["second"]]);
    expect(failures).toEqual([]);
  } finally {
    result.mount.dispose();
    store.dispose();
    flush();
    document.body.replaceChildren();
  }
});
it("RecordList enables native checkboxes for its bulk child and passes the checked stable row ids", async () => {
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
        ...confirmedAction,
        ...dataTable,
        ...actionMenu,
        ...filterBar,
        ...recordCards,
        ...recordListView,
        ...recordValue,
        ...recordRoutes,
        ...toast,
        ...loadingState,
        ...emptyState,
        ...button,
        ...callout,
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
  let loads = 0;
  const result = await mountProgramClient(await envelope(source(true)), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: {
      dispatch: async (call) => {
        calls.push(call);
        if (typeof call.args[0] === "string") {
          loads++;
          // RecordList's loader answers its rows and, under a filter, the unfiltered total.
          return {
            rows: [
              { id: "first", title: "First", status: "active" },
              { id: "second", title: "Second", status: "active" },
            ],
          };
        }
        return { count: 1 };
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
  const press = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === label)!
      .click();
  const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]")!;
  try {
    await until(() =>
      expect(host.querySelectorAll('input[aria-label^="Select row"]')).toHaveLength(2),
    );
    host.querySelector<HTMLInputElement>('input[aria-label="Select row first"]')!.click();
    await until(() =>
      expect(host.querySelector('[data-slot="data-table-bulk-bar"]')?.textContent).toContain(
        "1 selected",
      ),
    );
    press(host, "Delete selected");
    await until(() => expect(dialog().textContent).toContain("Delete 1 records from projects"));
    press(dialog(), "Cancel");
    await until(() => expect(dialog()).toBeNull());
    expect(calls.filter((call) => Array.isArray(call.args[0]))).toEqual([]);
    press(host, "Delete selected");
    await until(() => expect(dialog().textContent).toContain("Delete 1 records from projects"));
    press(dialog(), "Delete selected");
    // A program gets no live refresh: the list keeps its rows until its query polls again.
    await until(() => expect(dialog()).toBeNull());
    expect(loads).toBe(1);
    expect(calls.filter((call) => Array.isArray(call.args[0])).map((call) => call.args)).toEqual([
      [["first"]],
    ]);
    expect(failures).toEqual([]);
  } finally {
    result.mount.dispose();
    store.dispose();
    flush();
    document.body.replaceChildren();
  }
});
