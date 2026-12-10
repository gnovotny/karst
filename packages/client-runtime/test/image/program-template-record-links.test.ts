// @vitest-environment jsdom
import {
  TEMPLATE_DEPENDENCIES,
  templateClientEcosystem,
  templateEcosystem,
  templateRouterOwner,
} from "./fixtures/installed-ecosystem";
/**
 * RecordList title links and OpenRecordPageAction, and relationship labels in the filled loaders'
 * views, through production program assembly and the catalog composites. The document's record
 * routes are published as an island or client-owned revision publishes them; `recordHref` reads
 * them. Link role after hydration and client-side navigation are browser journey concerns.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  fillTemplate,
  placeFilledTemplate,
  prepareTemplate,
  type TemplateFillValue,
} from "@karst/nf-transform";
import { applyNfOperationsV1 } from "@karst/nf-transform/nf-operations";
import { mountProgramClient } from "@karst/client-runtime/program-client-mount";
import type {
  ProgramClientCrossHostCall,
  ProgramClientImagePort,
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
import * as button from "../../../catalog/src/solid/ui/button";
import * as readable from "../../../catalog/src/readable-label";
import * as actionMenu from "../../../catalog/src/solid/composite/action-menu";
import * as filterBar from "../../../catalog/src/solid/composite/filter-bar";
import * as dataTable from "../../../catalog/src/solid/composite/data-table";
import * as detailList from "../../../catalog/src/solid/composite/detail-list";
import * as recordDetailView from "../../../catalog/src/solid/composite/record-detail-view";
import * as recordCards from "../../../catalog/src/solid/composite/record-cards";
import * as recordListView from "../../../catalog/src/solid/composite/record-list-view";
import * as recordValue from "../../../catalog/src/solid/composite/record-value";
import * as recordRoutes from "../../../catalog/src/solid/record-routes";
import * as callout from "../../../catalog/src/solid/ui/callout";
import * as loadingState from "../../../catalog/src/solid/composite/loading-state";
import * as errorState from "../../../catalog/src/solid/composite/error-state";
import * as emptyState from "../../../catalog/src/solid/composite/empty-state";
import { installCatalogDomShims } from "../../../catalog/test/solid-harness";
import {
  publishRecordRouteMapV1,
  retractRecordRouteMapV1,
} from "../../src/image-shared/record-routes";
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

const MAIN = "karst-programs/links/Main.tsx";
const IMAGE = asReleaseImageId(`b3:${"6".repeat(32)}`);
const SELECTOR: AcceptedProjectRevisionSelectorV2 = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
};
const ROWS = [
  { id: "p1", title: "Ada", status: "active" },
  { id: "a b/c", title: "Bea", status: "archived" },
];
const NAMESPACE = Object.freeze({
  ...button,
  ...dataTable,
  ...actionMenu,
  ...filterBar,
  ...readable,
  ...detailList,
  ...recordDetailView,
  ...recordCards,
  ...recordListView,
  ...recordValue,
  ...recordRoutes,
  ...callout,
  ...loadingState,
  ...errorState,
  ...emptyState,
  ...button,
});

let restore: () => void;
beforeAll(() => {
  restore = installCatalogDomShims();
});
afterAll(() => restore());

/** Provides RecordDetail's selected id, as Selection does. */
const DETAIL_HOST = normalizeLibraryTemplateModuleV1(
  "templates/detail-host.tsx",
  `import type { JSX } from "@solidjs/web";
import { hole } from "karst/templates";
export function DetailHost() {
  const selectedId: () => string | undefined = () => "t1";
  return <div>{hole<JSX.Element>("detail")}</div>;
}`,
);
const files = [
  ...[
    "record-list",
    "open-record-page",
    "record-detail",
    "data-source",
    "rows-table",
    "rows-each",
    "field-value",
  ].map((name) =>
    normalizeLibraryTemplateModuleV1(
      `templates/${name}.tsx`,
      readFileSync(resolve(process.cwd(), `packages/catalog/src/templates/${name}.tsx`), "utf8"),
    ),
  ),
  DETAIL_HOST,
];
const table = (path: string, name: string) => {
  const result = prepareTemplate(
    files.find((file) => file.path === `templates/${path}.tsx`)!,
    name,
    { templateOrigin: "library" },
  );
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.table;
};

function source(presentation: "table" | "cards", titleLinks: boolean | undefined): string {
  const collection = { kind: "literal", value: "projects" } as const;
  return placed(table("record-list", "RecordList"), {
    collection,
    titleField: { kind: "field-path", path: ["title"] },
    detailField: { kind: "field-path", path: ["status"] },
    sortDescending: { kind: "literal", value: false },
    presentation: { kind: "literal", value: presentation },
    ...(titleLinks === undefined
      ? {}
      : { titleLinks: { kind: "literal", value: titleLinks } satisfies TemplateFillValue }),
    // As the library's fill completion derives it from titleLinks.
    titleLinked: { kind: "literal", value: titleLinks !== false },
    rowActions: {
      kind: "child-list",
      items: [
        {
          table: table("open-record-page", "OpenRecordPageAction"),
          fills: { collection, rowId: { kind: "scope-binding", name: "rowId" } },
        },
      ],
    },
  });
}

function placed(
  root: ReturnType<typeof table>,
  fills: Readonly<Record<string, TemplateFillValue>>,
): string {
  const filled = fillTemplate(root, fills, {
    program: null,
    instanceKey: "links",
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

const SCHEMA = `import { collection } from "karst/db";
export const Projects = collection("projects", { title: { type: "text", required: true }, status: { type: "enum", values: ["active", "archived"], required: true } });
export const People = collection("people", { name: { type: "text", required: true } }, { title: "name" });
export const Tasks = collection("tasks", { title: { type: "text", required: true }, owner: { type: "relationship", collection: "people" } });`;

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
              { path: "src/schema.ts", kind: "module", bytes: new TextEncoder().encode(SCHEMA) },
            ],
          },
          deliveryIntent: { clientArtifactId: IMAGE },
        },
        work: {},
      }) as never,
  };
  const assembled = await assembleProgram(
    { programId: "links", files: [{ path: MAIN, source }], selector: SELECTOR },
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
          [serverInterpreterEnvironmentModulePath("karst/db")]: "export const find = 1;",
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

/** Mounts the filled list with `pages` as the document's record routes; returns the rendered host. */
async function rendered(
  presentation: "table" | "cards",
  titleLinks: boolean | undefined,
  pages: ReadonlyMap<string, string>,
  check: (host: HTMLElement) => void | Promise<void>,
): Promise<void> {
  await mounted(
    source(presentation, titleLinks),
    async () => ({ rows: ROWS }),
    "Bea",
    pages,
    check,
  );
}

/** Mounts `program` with `pages` as the document's record routes once `ready` text renders. */
async function mounted(
  program: string,
  dispatch: (call: ProgramClientCrossHostCall) => Promise<unknown>,
  ready: string,
  pages: ReadonlyMap<string, string>,
  check: (host: HTMLElement) => void | Promise<void>,
): Promise<void> {
  const published = pageRoutes(pages);
  publishRecordRouteMapV1(published);
  const store = installClientExecution();
  const installed = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library: Object.freeze({ ...solidWeb, ...solid }),
    ecosystem: templateEcosystem(PROGRAM_CLIENT_ECOSYSTEM_ID, NAMESPACE),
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
  const result = await mountProgramClient(await envelope(program), {
    image,
    container: host,
    owner: templateRouterOwner(),
    dispatch: { dispatch },
    onFailure: (failure) => failures.push(failure),
  });
  if (!result.ok) throw result.cause ?? new Error(JSON.stringify(result.diagnostics));
  try {
    await vi.waitFor(() => {
      flush();
      expect(host.textContent).toContain(ready);
    });
    await check(host);
    expect(failures).toEqual([]);
  } finally {
    result.mount.dispose();
    store.dispose();
    retractRecordRouteMapV1(published);
    flush();
    document.body.replaceChildren();
  }
}

/** One record page per collection, as the registry holds them: collection → paths in route order. */
const pageRoutes = (pages: ReadonlyMap<string, string>) => ({
  records: new Map([...pages].map(([collection, path]) => [collection, [path]] as const)),
  lists: new Map<string, readonly string[]>(),
});
const PAGE = new Map([["projects", "/projects/:id"]]);
const links = (host: ParentNode, text: string) =>
  [...host.querySelectorAll("a")]
    .filter((anchor) => anchor.textContent?.trim() === text)
    .map((anchor) => anchor.getAttribute("href"));

describe("RecordList record links", () => {
  it.each(["table", "cards"] as const)(
    "%s: titles and Open link to the encoded record page; other values stay plain",
    async (presentation) => {
      await rendered(presentation, undefined, PAGE, (host) => {
        expect([...links(host, "Ada"), ...links(host, "Bea")]).toEqual([
          "/projects/p1",
          "/projects/a%20b%2Fc",
        ]);
        expect(links(host, "Open")).toEqual(["/projects/p1", "/projects/a%20b%2Fc"]);
        expect(host.querySelectorAll("a")).toHaveLength(4);
      });
    },
  );

  it.each(["table", "cards"] as const)(
    "%s: without a record page titles are plain text and Open renders nothing",
    async (presentation) => {
      await rendered(presentation, undefined, new Map([["people", "/people/:id"]]), (host) => {
        expect(host.textContent).toContain("Ada");
        expect(host.querySelectorAll("a")).toHaveLength(0);
        expect(host.textContent).not.toContain("Open");
      });
    },
  );

  it.each(["table", "cards"] as const)(
    "%s: titleLinks false keeps titles plain while Open still links",
    async (presentation) => {
      await rendered(presentation, false, PAGE, (host) => {
        expect([...links(host, "Ada"), ...links(host, "Bea")]).toEqual([]);
        expect(links(host, "Open")).toEqual(["/projects/p1", "/projects/a%20b%2Fc"]);
      });
    },
  );

  it.each(["table", "cards"] as const)(
    "%s: publishing and withdrawing the record page updates titles and Open in place",
    async (presentation) => {
      const rowSelector = presentation === "table" ? "tbody tr" : "[data-row-id]";
      await rendered(presentation, undefined, new Map(), async (host) => {
        const rowNodes = [...host.querySelectorAll(rowSelector)];
        expect(rowNodes).toHaveLength(2);
        expect(host.querySelectorAll("a")).toHaveLength(0);
        const page = pageRoutes(PAGE);
        publishRecordRouteMapV1(page);
        await vi.waitFor(() => {
          flush();
          expect(host.querySelectorAll("a")).toHaveLength(4);
        });
        expect([...links(host, "Ada"), ...links(host, "Bea")]).toEqual([
          "/projects/p1",
          "/projects/a%20b%2Fc",
        ]);
        expect(links(host, "Open")).toEqual(["/projects/p1", "/projects/a%20b%2Fc"]);
        expect([...host.querySelectorAll(rowSelector)]).toEqual(rowNodes);
        const empty = pageRoutes(new Map());
        publishRecordRouteMapV1(empty);
        await vi.waitFor(() => {
          flush();
          expect(host.querySelectorAll("a")).toHaveLength(0);
        });
        expect(host.textContent).toContain("Ada");
        expect(host.textContent).not.toContain("Open");
        expect([...host.querySelectorAll(rowSelector)]).toEqual(rowNodes);
        retractRecordRouteMapV1(empty);
      });
    },
  );
});

// `labels: true` rows: ownerId carries its label entry; the last task was created
// optimistically and has no `_labels` yet.
const TASKS = [
  {
    id: "t1",
    title: "Write",
    ownerId: "p 1",
    _labels: { ownerId: { label: "Grace", collection: "people", field: "name" } },
    _label: "Write",
  },
  { id: "t2", title: "Ship", ownerId: null, _labels: {}, _label: "Ship" },
  { id: "t3", title: "Draft", ownerId: "p2" },
];
const PEOPLE = new Map([["people", "/people/:id"]]);
const tasks = { kind: "literal", value: "tasks" } as const;
const ownerId = { kind: "field-path", path: ["ownerId"] } as const;
const ownerLinks = (host: ParentNode) =>
  [...host.querySelectorAll("a")].map((anchor) => [
    anchor.textContent?.trim(),
    anchor.getAttribute("href"),
  ]);
/** Server calls by loader: a list or DataSource load takes (search, filters), RecordDetail's (id). */
const loads = (calls: (readonly unknown[])[]) => async (call: ProgramClientCrossHostCall) => {
  calls.push(call.args);
  return call.args.length === 1 ? (TASKS.find((row) => row.id === call.args[0]) ?? null) : TASKS;
};
/** `loads` for a RecordList, whose loader answers `{ rows, total }`. */
const listLoads = (calls: (readonly unknown[])[]) => async (call: ProgramClientCrossHostCall) => ({
  rows: await loads(calls)(call),
});

describe("relationship labels", () => {
  const list = () =>
    placed(table("record-list", "RecordList"), {
      collection: tasks,
      titleField: { kind: "field-path", path: ["title"] },
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: "table" },
      titleLinks: { kind: "literal", value: false },
      titleLinked: { kind: "literal", value: false },
      columns: {
        kind: "literal",
        value: [
          { key: "title", header: "Title" },
          { key: "ownerId", header: "Owner" },
        ],
      },
    });

  it("RecordList shows owner labels linked to the people page, plain without one, and an optimistic row's id", async () => {
    await mounted(list(), listLoads([]), "Grace", PEOPLE, (host) => {
      // Sorted by title: Draft, Ship, Write.
      expect(
        [...host.querySelectorAll("tbody tr")].map((row) => row.children[1]?.textContent),
      ).toEqual(["p2", "", "Grace"]);
      expect(ownerLinks(host)).toEqual([["Grace", "/people/p%201"]]);
    });
    await mounted(list(), listLoads([]), "Grace", new Map(), (host) => {
      expect(host.textContent).toContain("Grace");
      expect(host.querySelectorAll("a")).toHaveLength(0);
    });
  });

  // A relationship titleField (RecordPages and MasterDetail allow one) shows its label; the title is
  // the row's own record link, never the related record's, and plain text with titleLinks false.
  const ownerTitled = (presentation: "table" | "cards", titleLinks: boolean) =>
    placed(table("record-list", "RecordList"), {
      collection: tasks,
      titleField: ownerId,
      sortDescending: { kind: "literal", value: false },
      presentation: { kind: "literal", value: presentation },
      titleLinks: { kind: "literal", value: titleLinks },
      titleLinked: { kind: "literal", value: titleLinks },
    });
  const BOTH = new Map([
    ["tasks", "/tasks/:id"],
    ["people", "/people/:id"],
  ]);

  it.each(["table", "cards"] as const)(
    "%s: a relationship titleField shows its label linked to the row's own page",
    async (presentation) => {
      await mounted(ownerTitled(presentation, true), listLoads([]), "Grace", BOTH, (host) => {
        expect(ownerLinks(host).sort()).toEqual([
          ["", "/tasks/t2"],
          ["Grace", "/tasks/t1"],
          ["p2", "/tasks/t3"],
        ]);
      });
    },
  );

  it.each(["table", "cards"] as const)(
    "%s: without the list's own record page a relationship title's label is plain text",
    async (presentation) => {
      await mounted(ownerTitled(presentation, true), listLoads([]), "Grace", PEOPLE, (host) => {
        expect(host.textContent).toContain("Grace");
        expect(host.querySelectorAll("a")).toHaveLength(0);
      });
    },
  );

  it.each(["table", "cards"] as const)(
    "%s: titleLinks false shows a relationship title's label as plain text",
    async (presentation) => {
      await mounted(ownerTitled(presentation, false), listLoads([]), "Grace", BOTH, (host) => {
        expect(host.textContent).toContain("Grace");
        expect(host.querySelectorAll("a")).toHaveLength(0);
      });
    },
  );

  it("RecordDetail shows the selected record's owner label linked, without _labels or _label fields", async () => {
    const calls: (readonly unknown[])[] = [];
    const detail = placed(table("detail-host", "DetailHost"), {
      detail: {
        kind: "child-template",
        table: table("record-detail", "RecordDetail"),
        fills: { collection: tasks, id: { kind: "scope-binding", name: "selectedId" } },
      },
    });
    await mounted(detail, loads(calls), "Grace", PEOPLE, (host) => {
      expect(calls).toEqual([["t1"]]);
      expect([...host.querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
        "Title",
        "Owner",
      ]);
      expect(ownerLinks(host)).toEqual([["Grace", "/people/p%201"]]);
    });
  });

  it("DataSource views: RowsTable and RowsEach FieldValue show owner labels linked; an optimistic row shows its id", async () => {
    const program = placed(table("data-source", "DataSource"), {
      collection: tasks,
      views: {
        kind: "child-list",
        items: [
          {
            table: table("rows-table", "RowsTable"),
            fills: {
              collection: tasks,
              rows: { kind: "scope-binding", name: "rows" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: ownerId,
            },
          },
          {
            table: table("rows-each", "RowsEach"),
            fills: {
              collection: tasks,
              rows: { kind: "scope-binding", name: "rows" },
              layout: { kind: "literal", value: "stack" },
              emptyText: { kind: "literal", value: "None" },
              content: {
                kind: "child-list",
                items: [
                  {
                    table: table("field-value", "FieldValue"),
                    fills: {
                      collection: tasks,
                      record: { kind: "scope-binding", name: "record" },
                      field: ownerId,
                    },
                  },
                ],
              },
            },
          },
        ],
      },
    });
    await mounted(program, loads([]), "Grace", PEOPLE, (host) => {
      expect(
        [...host.querySelectorAll("tbody tr")].map((row) => row.children[1]?.textContent),
      ).toEqual(["Grace", "", "p2"]);
      const each = host.querySelector("[data-layout]")!;
      expect([...each.children].map((row) => row.textContent)).toEqual(["Grace", "", "p2"]);
      expect(ownerLinks(host.querySelector("table")!)).toEqual([["Grace", "/people/p%201"]]);
      expect(ownerLinks(each)).toEqual([["Grace", "/people/p%201"]]);
    });
    // A people page addressed by the title: the label fills it.
    await mounted(program, loads([]), "Grace", new Map([["people", "/people/:name"]]), (host) => {
      const each = host.querySelector("[data-layout]")!;
      expect(ownerLinks(host.querySelector("table")!)).toEqual([["Grace", "/people/grace"]]);
      expect(ownerLinks(each)).toEqual([["Grace", "/people/grace"]]);
    });
  });
});

describe("Router requirement", () => {
  // A RecordList reads the Router's URL query (its filters live there) as it starts: under a host
  // owner without a Router above the mount, or under no owner, that read throws and the instance
  // fails to start with a coded user fault.
  const unrouted = (): unknown => solid.createRoot(() => solid.getOwner());
  it.each([
    ["a host owner without a Router", unrouted],
    ["no owner", (): unknown => undefined],
  ] as const)(
    "%s: the instance stops with KST_PROGRAM_CLIENT_INSTANCE_STOPPED startup-failed and renders no rows",
    async (_label, owner) => {
      const store = installClientExecution();
      const installed = {
        releaseImageId: IMAGE,
        installation: store,
        revealGeneration: 0,
        libraryId: PROGRAM_CLIENT_LIBRARY_ID,
        library: Object.freeze({ ...solidWeb, ...solid }),
        ecosystem: templateEcosystem(PROGRAM_CLIENT_ECOSYSTEM_ID, NAMESPACE),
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
      const result = await mountProgramClient(await envelope(source("table", undefined)), {
        image,
        container: host,
        owner: owner(),
        dispatch: { dispatch: async () => ({ rows: ROWS }) },
        onFailure: (failure) => failures.push(failure),
      });
      try {
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error("the instance started");
        expect(result.diagnostics).toMatchObject([
          {
            code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
            fault: "user",
            reason: "startup-failed",
            repair: {
              id: "resubmit-program",
              params: { reason: "startup-failed", causeCode: null },
            },
          },
        ]);
        expect(String(result.cause)).toMatch(/Context has no provider above/u);
        flush();
        expect(failures).toEqual([]);
        expect(host.textContent).not.toContain("Bea");
      } finally {
        if (result.ok) result.mount.dispose();
        store.dispose();
        flush();
        document.body.replaceChildren();
      }
    },
  );
});
