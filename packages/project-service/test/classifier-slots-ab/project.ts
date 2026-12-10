// The A/B harness's two fixture projects, each an in-memory project behind the real source target
// tool host and coordinator, whose batches, instance reads and catalog the project's real template
// filler serves (as `application-projection-element-routes.test.ts` builds it), and the real
// classifier controller over them through authoring's request port, as serving composes it.
// Nothing here calls a classifier: the caller supplies the client.
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { SourceTargetToolHostV1 } from "@karst/authoring-surface/source-target-tools";
import { readStarter } from "@karst/catalog/starters";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import type { CatalogRecordV1 } from "@karst/nf-core";
import { catalogRecordsOfModulesV1 } from "@karst/nf-transform";

import { ownRetainedApplicationBatchV1 } from "../../src/application-write.js";
import { changedModulesV1 } from "../../src/catalog-record-writes.js";
import { createProjectCatalogServing } from "../../src/catalog-serving.js";
import { createClassifierAuthoringRequests } from "../../src/classifier-authoring-requests.js";
import type { ClassifierClient } from "@karst/classifier/client";
import {
  classifierOverAuthoringRequests,
  createClassifierController,
} from "@karst/classifier/controller";
import type { ClassifierController } from "@karst/classifier/turn";
import {
  createProjectTemplateFillerV1,
  type ProjectTemplateFillerV1,
} from "../../src/program-template-fill.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../../src/source-target-tool-host.js";
import { CHECKOUT_STARTERS } from "../checkout-starters.js";
import { ADMIN_SOURCES, ADMIN_WRITES } from "./heldout2/app.js";

type Sources = readonly { readonly path: string; readonly source: string }[];
const target = { kind: "project" } as const;

/**
 * The fixtures of decision D3: ui-demo's `/cards`, and a CRUD project with one more placed
 * instance; the held-out set's book club app, which no rule was tuned on; and the second held-out
 * set's store admin dashboard (`heldout2/app.ts`).
 */
export type SlotsFixtureId = "ui-demo" | "crud" | "bookclub" | "admin";
export const SLOTS_FIXTURES: readonly SlotsFixtureId[] = ["ui-demo", "crud", "bookclub", "admin"];

/**
 * The held-out book club app before its writes: a home page of hand-written catalog cards, with
 * icon buttons, same-looking buttons and nested card parts. The CRUD assembly over `books` and one
 * CountCard on Home follow.
 */
const BOOKCLUB_SOURCES: Sources = [
  {
    path: "src/app.tsx",
    source: `import { createRouter } from "@solidjs/router";
import { Button } from "karst/catalog";

import { Members } from "./cards/members";
import { NextMeeting } from "./cards/next-meeting";
import { ReadingList } from "./cards/reading-list";
import { IconBell } from "./icons";

function Home() {
  return (
    <main class="grid gap-6 p-8">
      <header class="flex items-center justify-between">
        <h1 class="text-3xl font-bold">Book club</h1>
        <Button variant="ghost" size="icon">
          <IconBell class="size-4" />
        </Button>
      </header>
      <div class="grid gap-4 md:grid-cols-2">
        <NextMeeting />
        <ReadingList />
        <Members />
      </div>
      <footer class="text-sm text-muted-foreground">We meet every second Thursday</footer>
    </main>
  );
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
  },
  {
    path: "src/icons.tsx",
    source: `import type { ComponentProps } from "@solidjs/web";

type IconProps = ComponentProps<"svg">;

export function IconBell(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    </svg>
  );
}

export function IconCalendar(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
    </svg>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
    </svg>
  );
}

export function IconUserPlus(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6" />
    </svg>
  );
}
`,
  },
  {
    path: "src/cards/next-meeting.tsx",
    source: `import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "karst/catalog";

import { IconCalendar } from "../icons";

export function NextMeeting() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Next meeting</CardTitle>
        <CardDescription>Thursday at 7 pm in the library</CardDescription>
      </CardHeader>
      <CardContent>
        <p class="text-sm">This month we discuss The Left Hand of Darkness.</p>
      </CardContent>
      <CardFooter class="flex gap-2">
        <Button>RSVP</Button>
        <Button variant="outline">
          <IconCalendar class="mr-2 size-4" />
          Add to calendar
        </Button>
      </CardFooter>
    </Card>
  );
}
`,
  },
  {
    path: "src/cards/reading-list.tsx",
    source: `import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "karst/catalog";

import { IconTrash } from "../icons";

export function ReadingList() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Reading list</CardTitle>
        <CardDescription>Books we plan to read this year</CardDescription>
      </CardHeader>
      <CardContent class="grid gap-2">
        <div class="flex items-center justify-between">
          <span>Piranesi</span>
          <Button variant="ghost" size="icon">
            <IconTrash class="size-4" />
          </Button>
        </div>
        <div class="flex items-center justify-between">
          <span>Kindred</span>
          <Button variant="ghost" size="icon">
            <IconTrash class="size-4" />
          </Button>
        </div>
      </CardContent>
      <CardFooter>
        <Button variant="secondary">Suggest a book</Button>
      </CardFooter>
    </Card>
  );
}
`,
  },
  {
    path: "src/cards/members.tsx",
    source: `import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "karst/catalog";

import { IconUserPlus } from "../icons";

export function Members() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Members</CardTitle>
        <CardDescription>Who is reading with us</CardDescription>
      </CardHeader>
      <CardContent class="grid gap-3">
        <div class="flex items-center justify-between">
          <div>
            <p class="font-medium">Ada Park</p>
            <p class="text-sm text-muted-foreground">ada@example.com</p>
          </div>
          <Button variant="outline">Message</Button>
        </div>
        <div class="flex items-center justify-between">
          <div>
            <p class="font-medium">Ben Ortiz</p>
            <p class="text-sm text-muted-foreground">ben@example.com</p>
          </div>
          <Button variant="outline">Message</Button>
        </div>
      </CardContent>
      <CardFooter>
        <Button class="w-full">
          <IconUserPlus class="mr-2 size-4" />
          Invite a member
        </Button>
      </CardFooter>
    </Card>
  );
}
`,
  },
];

/** The book club's writes: the CRUD assembly over `books`, then one CountCard placed on Home. */
const BOOKCLUB_WRITES: readonly (readonly object[])[] = [
  [
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "books",
        fields: [
          { name: "title", type: "text", required: true },
          { name: "author", type: "text", required: true },
          { name: "status", type: "enum", values: ["want", "reading", "read"], required: true },
        ],
        titleField: "title",
      },
    },
  ],
  [
    {
      kind: "instance.create",
      template: { library: "CountCard" },
      fills: {
        collection: { kind: "literal", value: "books" },
        label: { kind: "literal", value: "Books read" },
      },
      placement: {
        kind: "jsx",
        parent: { kind: "component", path: "src/app.tsx", name: "Home" },
        placement: { kind: "last" },
      },
    },
  ],
];

/**
 * The CRUD project before its writes: an App whose Router table has a home page of hand-written
 * elements. CRUD's pages join that table.
 */
const CRUD_APP = `import { createRouter } from "@solidjs/router";
import { Button } from "karst/catalog";

function Home() {
  return (
    <main class="grid gap-4 p-8">
      <h1 class="text-3xl font-bold">Team tasks</h1>
      <p class="text-muted-foreground">Plan the week and track what is done.</p>
      <section class="flex gap-2">
        <a href="/tasks">Open the task list</a>
        <Button variant="outline">Invite a teammate</Button>
      </section>
      <footer class="text-sm">Made by the operations team</footer>
    </main>
  );
}

const Router = createRouter({ routes: [{ path: "/", component: Home }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`;

/** The CRUD project's writes: the CRUD assembly over a new collection, then one CountCard placed on Home. */
const CRUD_WRITES: readonly (readonly object[])[] = [
  [
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "tasks",
        fields: [
          { name: "title", type: "text", required: true },
          { name: "status", type: "enum", values: ["open", "doing", "done"], required: true },
          { name: "due", type: "date", required: false },
        ],
        titleField: "title",
      },
    },
  ],
  [
    {
      kind: "instance.create",
      template: { library: "CountCard" },
      fills: {
        collection: { kind: "literal", value: "tasks" },
        label: { kind: "literal", value: "Open tasks" },
      },
      placement: {
        kind: "jsx",
        parent: { kind: "component", path: "src/app.tsx", name: "Home" },
        placement: { kind: "last" },
      },
    },
  ],
];

export interface SlotsProject {
  readonly id: SlotsFixtureId;
  /** The project's source after its writes. */
  readonly files: () => Sources;
  /** The real controller over this project, asking `client`. */
  controller(client: ClassifierClient): ClassifierController;
  /** The filler's catalog session at the head: element facts, owned declarations, collections, instances. */
  catalog(): ReturnType<ProjectTemplateFillerV1["catalog"]>;
  /** The host's observation of the head, with its semantic facts, as the controller reads it. */
  observe(): ReturnType<SourceTargetToolHostV1["observe"]>;
  readonly basis: () => SourceTargetBasisV1;
  close(): Promise<void>;
}

/** One fixture project, its writes saved through the real host. */
export async function openSlotsProject(id: SlotsFixtureId): Promise<SlotsProject> {
  let files: Sources =
    id === "ui-demo"
      ? readStarter("ui-demo", CHECKOUT_STARTERS).files.map((file) => ({
          path: file.path,
          source: file.content,
        }))
      : id === "crud"
        ? [{ path: "src/app.tsx", source: CRUD_APP }]
        : id === "bookclub"
          ? BOOKCLUB_SOURCES
          : ADMIN_SOURCES;
  const records = new Map<string, CatalogRecordV1>();
  const normOf = (sources: Sources) =>
    normalizeProjectSourcesForDerive(
      sources.filter((file) => /\.(?:tsx?|jsx?)$/u.test(file.path)),
      {
        catalogRecords: (digest) => records.get(digest),
        authorImportableMembership: acceptedSourceAuthorImportableMembership(),
        nodeBuiltinImports: "admitted",
      },
    );
  let norm = await normOf(files);
  let seq = 0;
  const head = () => ({
    sessionId: `classifier-slots-ab-${id}`,
    walEpoch: "epoch",
    seq,
    projectId: `npr2_b3:${"c".repeat(32)}` as const,
  });
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${seq.toString(16).padStart(32, "a")}`,
        acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
      },
      head: head(),
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const snapshotOf = () => (basis() as Extract<SourceTargetBasisV1, { kind: "project" }>).snapshot;
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    entryModule: "src/app.tsx",
    currentSnapshot: snapshotOf,
    normalize: (sources) => normOf(sources),
    acceptedNormProject: async () => ({ kind: "available", project: norm }),
    history: {
      readCatalogRecords: (digests: readonly string[]) =>
        new Map(
          digests.flatMap((digest) =>
            records.has(digest) ? [[digest, records.get(digest)!] as const] : [],
          ),
        ),
      readHistoryPage: () => Promise.reject(new Error("no accepted history")),
      loadAcceptedRevision: async () =>
        ({
          kind: "loaded",
          value: {
            ...snapshotOf().accepted,
            head: head(),
            derivationAuthority: { derivationContextId: snapshotOf().derivationContextId },
            admissionConfiguration: {
              defaultExecutor: { client: "esm", server: "esm" },
              interpreterProfile: "relaxed",
            },
          },
          material: {
            source: {
              files: files.map((file) => ({
                path: file.path,
                bytes: new TextEncoder().encode(file.source),
              })),
            },
          },
        }) as never,
    },
  });
  const roster = () =>
    authoredSiteRoster({
      revision: 1,
      head: head(),
      rows: deriveAuthenticatedAuthoredSiteRows(norm),
    });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => ({
      entryModule: "src/app.tsx",
      target,
      basis: basis(),
      files,
      context: files,
      roster: roster(),
      comments: norm.files.flatMap((file) =>
        file.sourceComments === undefined ? [] : [file.sourceComments],
      ),
      norm,
    }),
    allowsWrite: () => true,
    prepare: async () => ({ kind: "prepared", plan: {} }),
    save: async (plan) => {
      files = (plan as { files: Sources }).files;
      norm = await normOf(files);
      seq += 1;
      return { kind: "saved", basis: basis() };
    },
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
    confirmationPlan: (plan) => plan,
    prepareBatch: async (batch, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const set = await filler.applyBatch(
        {
          kind: "project",
          snapshot: observed.basis.snapshot,
          batch: ownRetainedApplicationBatchV1(JSON.parse(JSON.stringify(batch))),
        },
        norm,
      );
      if (set.kind !== "applied")
        return set.kind === "unchanged"
          ? set
          : {
              kind: "refused",
              diagnostics: set.diagnostics,
              ...(set.entries === undefined ? {} : { entries: set.entries }),
            };
      for (const [digest, record] of catalogRecordsOfModulesV1(
        changedModulesV1(set.executed.outcome),
      ))
        records.set(digest, record);
      return {
        kind: "prepared",
        plan: { files: set.files } as never,
        modules: set.modules,
        entries: set.entries,
      };
    },
    // As the project adapter answers them, from the filler's catalog session at the head.
    instances: async (query, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const catalog = await filler.catalog({ kind: "project", snapshot: observed.basis.snapshot });
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const result = catalog.instances(query);
      if (result.kind !== "planned") return result;
      const { nf: _nf, ...planned } = result;
      return planned;
    },
    templates: async (query, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const catalog = await filler.catalog({ kind: "project", snapshot: observed.basis.snapshot });
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const result =
        query.kind === "list"
          ? catalog.list()
          : query.kind === "read-blueprint"
            ? await catalog.readBlueprint(query.blueprint, query.params)
            : catalog.read(query.template, query.fills as never);
      if (result.kind === "refused") return { kind: "refused", diagnostics: result.diagnostics };
      if (result.kind === "listed")
        return {
          kind: "listed",
          templates: result.templates,
          blueprints: result.blueprints,
          diagnostics: result.diagnostics,
        };
      if (result.kind === "blueprint")
        return {
          kind: "blueprint",
          blueprint: result.blueprint,
          description: result.description,
          params: result.params,
          parts: result.parts,
          targets: result.targets,
          diagnostics: result.diagnostics,
        };
      return {
        kind: "read",
        template: result.template,
        description: result.description,
        slots: result.slots,
        diagnostics: result.diagnostics,
        ...(result.collection === undefined ? {} : { collection: result.collection }),
        ...(result.page === undefined ? {} : { page: result.page }),
      };
    },
    applicationCatalog: async (observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const catalog = await filler.catalog({ kind: "project", snapshot: observed.basis.snapshot });
      if ("kind" in catalog) return { kind: "refused", diagnostics: catalog.diagnostics };
      const owned = catalog.ownedDeclarations(),
        listed = catalog.instances({ kind: "list" }),
        assemblies = catalog.instances({ kind: "assembly-list" });
      if (owned.kind !== "owned" || listed.kind !== "listed" || assemblies.kind !== "assemblies")
        throw new Error(JSON.stringify([owned, listed, assemblies]));
      return {
        kind: "available",
        catalog: {
          owned: owned.declarations,
          instances: listed.instances,
          assemblies: assemblies.assemblies,
        },
      };
    },
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  if (id !== "ui-demo") {
    for (const [index, operations] of (id === "crud"
      ? CRUD_WRITES
      : id === "bookclub"
        ? BOOKCLUB_WRITES
        : ADMIN_WRITES
    ).entries()) {
      const result = await host.mutate(target, {
        operation: "application-write",
        applicationWrite: ownApplicationWriteRequestV1({ operations }),
        routable: true,
        context: {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${(index + 1).toString(16).padStart(32, "0")}`,
          attachment: { revision: 1, client: "other", key: "classifier-slots-ab" },
        },
      });
      if (result.status !== "saved")
        throw new Error(
          `the ${id} fixture's write ${index} was not saved: ${JSON.stringify(result)}`,
        );
    }
  }
  return {
    id,
    files: () => files,
    basis,
    catalog: () => filler.catalog({ kind: "project", snapshot: snapshotOf() }),
    observe: () => host.observe(target, "classifier-slots-ab", "draft"),
    controller(client) {
      const over = classifierOverAuthoringRequests(
        createClassifierAuthoringRequests({
          host,
          programs: () => undefined,
          projectTemplates: () => filler,
        }),
      );
      return createClassifierController({
        catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        client,
        host: () => over.host,
        catalog: (request) => over.catalog(request),
        spellCheck: async () => false,
      });
    },
    close: () => filler.close(),
  };
}
