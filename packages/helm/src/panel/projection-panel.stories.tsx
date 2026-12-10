import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import type { AuthoredDeclarationRef, AuthoredElementHead } from "@karst/atlas";
import type {
  ApplicationAreaDiagnosticV1,
  ApplicationEdgeV1,
  ApplicationElementSiteV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import { createSignal, onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import type {
  ApplicationProjectionGraphReplyV1,
  ApplicationProjectionWriteOutcomeV1,
  ApplicationProjectionWriteRequestV1,
} from "../projection-protocol";
import type { HistoryStatusSource } from "./history-channel";
import type { ApplicationReply } from "./application-channel";
import type { ProjectionChannel } from "./projection-channel";
import { mountProjectionPanel } from "./projection-panel";
import { indexProjectionGraph } from "./projection-model";
import { buildProjectionStructureV1, type ProjectionStructureRowV1 } from "./projection-structure";
import type { ProjectionStructureActions } from "./projection-structure-actions";
import { projectionStructureVisibleRowsV1 } from "./projection-structure-keys";
import { PROJECTION_NO_STRUCTURE_SELECTION_V1 } from "./projection-structure-selection";
import { StructureView, type StructureViewDragV1 } from "./projection-structure-view";
import type { StructureDragIndicatorV1 } from "./structure-drag";

const meta = { title: "Helm/Projection" } satisfies Meta;

export default meta;

type Selector = NonNullable<BrowserHistoryStatusV1["latest"]>;

const SELECTOR: Selector = {
  acceptedRevisionId: `apr2_b3:${"a".repeat(31)}7`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(31)}7`,
};

const BASIS: SourceTargetBasisV1 = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: SELECTOR,
    head: { sessionId: "s", walEpoch: "e", seq: 7, projectId: `npr2_b3:${"c".repeat(32)}` },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  },
};

const area = (slug: string, name: string, memberCount: number): ApplicationRowV1 => ({
  id: `area:${slug}`,
  kind: "area",
  name,
  memberCount,
});

// A small invoicing app: billing ⊃ ledger, customers, and an `App` and a `Badge` outside any area.
const ROWS: readonly ApplicationRowV1[] = [
  area("billing", "Billing", 4),
  area("ledger", "Ledger", 1),
  area("customers", "Customers", 3),
  {
    id: "collection:customers",
    kind: "collection",
    name: "customers",
    area: "customers",
    fields: [],
  },
  {
    id: "route:/",
    kind: "route",
    name: "/",
    area: "billing",
    areaInferred: { rule: "renders", via: ["decl:billing/invoice#Invoice"] },
  },
  {
    id: "a:list",
    kind: "assembly",
    name: "Customer list",
    area: "customers",
    blueprint: { name: "list", version: "1" },
    integrity: "clean",
  },
  {
    id: "decl:customers/list#List",
    kind: "component",
    name: "List",
    area: "customers",
    assembly: "a:list",
  },
  { id: "decl:billing/invoice#Invoice", kind: "component", name: "Invoice", area: "billing" },
  {
    id: "decl:billing/invoice#total",
    kind: "code",
    name: "total",
    declaration: "function",
    area: "billing",
    areaInferred: { rule: "co-location", via: ["decl:billing/invoice#Invoice"] },
  },
  {
    id: "decl:billing/invoice#InvoiceProps",
    kind: "code",
    name: "InvoiceProps",
    declaration: "type",
    area: "billing",
  },
  { id: "decl:ledger#Entry", kind: "component", name: "Entry", area: "ledger" },
  { id: "decl:app#App", kind: "component", name: "App" },
  {
    id: "decl:lib/badge#Badge",
    kind: "component",
    name: "Badge",
    areaCandidates: ["customers", "billing"],
  },
];

const EDGES: readonly ApplicationEdgeV1[] = [
  { kind: "contains", from: "area:billing", to: "area:ledger" },
  { kind: "renders", from: "decl:app#App", to: "decl:billing/invoice#Invoice" },
  { kind: "renders", from: "decl:app#App", to: "decl:customers/list#List" },
  { kind: "uses", from: "decl:billing/invoice#Invoice", to: "decl:billing/invoice#total" },
  { kind: "uses", from: "decl:billing/invoice#Invoice", to: "decl:billing/invoice#InvoiceProps" },
  { kind: "renders", from: "decl:customers/list#List", to: "decl:lib/badge#Badge" },
];

// `Badge` is tagged for two areas, and `App` belongs to none.
const DIAGNOSTICS: readonly ApplicationAreaDiagnosticV1[] = [
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "conflicting-tags",
    nodes: ["decl:lib/badge#Badge"],
    repair: {
      id: "apply-application-operation",
      params: { operation: "member.move", node: "decl:lib/badge#Badge" },
    },
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "member-tag",
    nodes: ["decl:app#App"],
    paths: ["src/app.tsx"],
    repair: {
      id: "apply-application-operation",
      params: { operation: "member.tag", node: "decl:app#App", area: "billing" },
    },
  },
];

const GRAPH: ApplicationProjectionGraphReplyV1 = {
  revision: 1,
  outcome: "graph",
  basis: BASIS,
  graph: {
    basis: BASIS,
    rows: ROWS,
    edges: EDGES,
    modules: {
      "billing/invoice": "src/billing/invoice.tsx",
      "customers/list": "src/customers/list.tsx",
      "lib/badge": "src/lib/badge.tsx",
      ledger: "src/ledger.tsx",
      app: "src/app.tsx",
    },
  },
  areaDiagnostics: DIAGNOSTICS,
};

// The Structure view's elements: Invoice uses Entry (which expands into its own elements), the
// lib Badge, and a package's Chart (a stopped expansion).
const ROSTER = `b3:${"e".repeat(64)}` as const;
const declaration = (modulePath: string, localName: string): AuthoredDeclarationRef => ({
  scope: "module",
  modulePath,
  localName,
});
const INVOICE = declaration("src/billing/invoice.tsx", "Invoice");
const ENTRY = declaration("src/ledger.tsx", "Entry");
const BADGE = declaration("src/lib/badge.tsx", "Badge");
const site = (
  owner: AuthoredDeclarationRef,
  siteId: string,
  head: AuthoredElementHead,
  parent?: string,
): ApplicationElementSiteV1 => ({
  address: {
    rosterId: ROSTER,
    ref: { container: { kind: "declaration", declaration: owner }, siteId },
  },
  head,
  ...(parent === undefined
    ? {}
    : {
        parent: {
          rosterId: ROSTER,
          ref: { container: { kind: "declaration", declaration: owner }, siteId: parent },
        },
      }),
  direct: parent !== undefined,
  // Its line is its site's number: `s4` starts on line 4.
  line: Number(siteId.slice(1)),
});
const tag = (name: string): AuthoredElementHead => ({ kind: "intrinsic", tag: name });
const use = (binding: AuthoredDeclarationRef): AuthoredElementHead => ({
  kind: "component",
  binding,
});
const ELEMENTS: Readonly<Record<string, readonly ApplicationElementSiteV1[]>> = {
  "decl:billing/invoice#Invoice": [
    site(INVOICE, "s1", tag("article")),
    site(INVOICE, "s2", tag("h2"), "s1"),
    site(INVOICE, "s3", { kind: "control-flow", binding: "For" }, "s1"),
    site(INVOICE, "s4", use(ENTRY), "s3"),
    site(INVOICE, "s5", use(BADGE), "s1"),
    site(INVOICE, "s6", use(declaration("src/billing/invoice.tsx", "Chart")), "s1"),
    site(INVOICE, "s7", tag("footer"), "s1"),
  ],
  "decl:ledger#Entry": [
    site(ENTRY, "s1", tag("li")),
    site(ENTRY, "s2", tag("span"), "s1"),
    site(ENTRY, "s3", tag("strong"), "s1"),
  ],
  "decl:lib/badge#Badge": [site(BADGE, "s1", tag("span"))],
};

const NOTHING_SAVED = {
  kind: "unknown",
  message: "This story saves and inspects nothing.",
} as const satisfies ApplicationReply<never>;

/** A node's whole read: its edges and its elements. */
const detailOf = (row: ApplicationRowV1) => ({
  outcome: "read" as const,
  node: row,
  edges: EDGES.filter((edge) => edge.from === row.id || edge.to === row.id),
  elements: ELEMENTS[row.id] ?? [],
  sites: [],
});

/** Serves `graph` and each node's detail from it; every other route answers that it does nothing. */
function fixtureChannel(graph: () => ApplicationReply<ApplicationProjectionGraphReplyV1>) {
  const channel: ProjectionChannel = {
    graph: () => Promise.resolve(graph()),
    read: (request) => {
      const node = request.node as ApplicationNodeIdV1 | undefined;
      const row = ROWS.find((item) => item.id === node);
      if (row === undefined)
        return Promise.resolve({
          kind: "refused",
          diagnostics: [
            { code: "KST_HISTORY_REQUEST_INVALID", fault: "user", message: "No node has that id." },
          ],
        });
      return Promise.resolve({
        kind: "served",
        value: {
          revision: 1,
          outcome: "read",
          basis: BASIS,
          result: detailOf(row),
        },
      });
    },
    element: () => Promise.resolve(NOTHING_SAVED),
    catalog: () => Promise.resolve(NOTHING_SAVED),
    check: () => Promise.resolve(NOTHING_SAVED),
    write: () => Promise.resolve(NOTHING_SAVED),
    rebase: () => Promise.resolve(NOTHING_SAVED),
  };
  return channel;
}

/** History status at the graph's basis, so the store reads the graph once. */
const history: HistoryStatusSource = {
  subscribe(listener) {
    listener({
      incarnation: "inc-1",
      selection: { mode: "latest", generation: 7 },
      activation: { kind: "active" },
      latest: SELECTOR,
      latestSequence: 7,
      shortLength: 7,
      active: { selector: SELECTOR, sequence: 7, versionId: "ver-7" },
      served: {
        selector: SELECTOR,
        sequence: 7,
        versionId: "ver-7",
        clientImageId: "img-7",
        promotionCursor: { epoch: "epoch-1", seq: 7 },
        availability: "active",
      },
      agentEditing: false,
      untouchedStarter: null,
      starterContent: false,
    });
    return () => {};
  },
};

/** Mounts the tab as the shell does, with the story's Helm shell marked open on the Projection tab. */
function Tab(props: {
  readonly channel: ProjectionChannel;
  /** The shell's G6 loader; the frozen asset by default. */
  readonly loadGraph?: () => Promise<unknown>;
}) {
  let mount: ReturnType<typeof mountProjectionPanel> | undefined;
  onCleanup(() => mount?.dispose());
  return (
    <div
      class="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground font-sans"
      style={{ width: "520px", height: "100vh" }}
      ref={(element: HTMLDivElement) => {
        queueMicrotask(() => {
          const shell = element.closest<HTMLElement>("[data-helm-shell]");
          if (shell) {
            shell.dataset.state = "open";
            shell.dataset.tab = "projection";
          }
          // The shell installs the G6 loader on the tab's host (`project-browser-settings.ts`).
          Object.assign(element, {
            karstLoadProjectionGraph:
              props.loadGraph ?? (() => import("./projection-graph-runtime")),
          });
          mount = mountProjectionPanel(element, { channel: props.channel, history });
        });
      }}
    />
  );
}

/** Three areas, a dozen nodes and two area diagnostics in the outline; Graph loads G6. */
export const Populated: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(() => ({ kind: "served", value: GRAPH }))} />,
};

/** The graph read refused (the head moved while its catalog session opened): the diagnostic shows with Retry. */
export const Refused: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(() => ({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_TARGET_STALE",
            fault: "user",
            message: "The project basis moved; reread before filling",
            repair: { id: "reread-source-basis", params: { reason: "expected-hash" } },
          },
        ],
      }))}
    />
  ),
};

/** The project serves no projection route. */
export const Unavailable: StoryObj<typeof meta> = {
  render: () => <Tab channel={fixtureChannel(() => ({ kind: "unavailable" }))} />,
};

const POPULATED = () => fixtureChannel(() => ({ kind: "served", value: GRAPH }));

/** Waits for `find` to return an element, then clicks it. */
const clickWhen = async (
  find: () => HTMLElement | null | undefined,
  what: string,
): Promise<void> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const element = find();
    if (element) {
      element.click();
      return;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
const outlineRow = (name: string) => () =>
  [...document.querySelectorAll<HTMLElement>("[data-projection-node] button[title]")].find(
    (button) => button.textContent === name,
  );
const graphToggle = () => document.querySelector<HTMLElement>('button[aria-label="Graph"]');

/** The graph read has not answered. */
export const Loading: StoryObj<typeof meta> = {
  render: () => <Tab channel={{ ...POPULATED(), graph: () => new Promise(() => {}) }} />,
};

/** A filter that matches nothing: No matches, with Clear filter. */
export const NoMatches: StoryObj<typeof meta> = {
  render: () => <Tab channel={POPULATED()} />,
  play: async () => {
    await clickWhen(outlineRow("Invoice"), "the outline");
    const field = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    field.value = "zzz";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  },
};

/** A component selected: its detail under the tree, and its Structure. */
export const NodeSelected: StoryObj<typeof meta> = {
  render: () => <Tab channel={POPULATED()} />,
  play: () => clickWhen(outlineRow("Invoice"), "Invoice"),
};

/** The selected component's Structure with Entry's definition open and a package use stopped. */
export const StructureExpanded: StoryObj<typeof meta> = {
  render: () => <Tab channel={POPULATED()} />,
  play: async () => {
    await clickWhen(outlineRow("Invoice"), "Invoice");
    await clickWhen(
      () =>
        document.querySelector<HTMLElement>(
          '[data-projection-structure-tree] button[aria-label="Expand Entry"]',
        ),
      "Entry's toggle",
    );
  },
};

/** The node detail read failed: the failure with Retry. */
export const DetailFailed: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={{
        ...POPULATED(),
        read: () =>
          Promise.resolve({
            kind: "refused",
            diagnostics: [
              {
                code: "KST_HISTORY_REQUEST_INVALID",
                fault: "user",
                message: "The detail read timed out.",
              },
            ],
          }),
      }}
    />
  ),
  play: () => clickWhen(outlineRow("Invoice"), "Invoice"),
};

/** The graph in the tab: the dotted board with its zoom toolbar. */
export const GraphInTab: StoryObj<typeof meta> = {
  render: () => <Tab channel={POPULATED()} />,
  play: () => clickWhen(graphToggle, "Graph"),
};

/** G6 could not load: the failure shows as the board's status pill. */
export const GraphFailed: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={POPULATED()}
      loadGraph={() => Promise.reject(new Error("the graph module could not be fetched"))}
    />
  ),
  play: () => clickWhen(graphToggle, "Graph"),
};

/** The node detail read has not answered. */
export const DetailLoading: StoryObj<typeof meta> = {
  render: () => <Tab channel={{ ...POPULATED(), read: () => new Promise(() => {}) }} />,
  play: () => clickWhen(outlineRow("Invoice"), "Invoice"),
};

/** A project with nodes and no areas: its groups sit at the top, with no unassigned branch. */
export const NoAreas: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(() => ({
        kind: "served",
        value: {
          ...GRAPH,
          graph: {
            ...GRAPH.graph,
            rows: GRAPH.graph.rows.flatMap((row) => {
              if (row.kind === "area") return [];
              const {
                area: _area,
                areaInferred: _inferred,
                areaCandidates: _candidates,
                ...rest
              } = row;
              return [rest as ApplicationRowV1];
            }),
            edges: GRAPH.graph.edges.filter((edge) => edge.kind !== "contains"),
          },
          areaDiagnostics: [],
        },
      }))}
    />
  ),
};

/** A project with no areas, nodes or edges yet. */
export const EmptyProjection: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={fixtureChannel(() => ({
        kind: "served",
        value: {
          ...GRAPH,
          graph: { ...GRAPH.graph, rows: [], edges: [], modules: {} },
          areaDiagnostics: [],
        },
      }))}
    />
  ),
};

// One Tag repair per node outside its area, each answered differently: refused as stale (the
// application changed), an unknown outcome, a confirmation, a refusal, and one still saving.
const REPAIR_OUTCOMES: readonly (readonly [
  ApplicationNodeIdV1,
  string,
  () => Promise<ApplicationReply<ApplicationProjectionWriteOutcomeV1>>,
])[] = [
  [
    "decl:app#App",
    "src/app.tsx",
    () =>
      Promise.resolve({
        kind: "refused",
        diagnostics: [
          { code: "KST_SOURCE_TARGET_STALE", fault: "user", message: "The basis moved on." },
        ],
      }),
  ],
  [
    "decl:billing/invoice#total",
    "src/billing/invoice.tsx",
    () => Promise.resolve({ kind: "unknown", message: "The connection closed before the reply." }),
  ],
  [
    "decl:customers/list#List",
    "src/customers/list.tsx",
    () =>
      Promise.resolve({
        kind: "served",
        value: {
          revision: 1,
          outcome: "confirmation-required",
          basis: BASIS,
          diagnostics: [],
          confirmation: {
            operationId: "ati1_b3:op",
            assessmentId: "aa2_b3:a",
            reasons: ["blast-radius-budget-exceeded"],
            misfits: [],
          },
        },
      }),
  ],
  [
    "decl:ledger#Entry",
    "src/ledger.tsx",
    () =>
      Promise.resolve({
        kind: "refused",
        diagnostics: [
          {
            code: "KST_RESET_MANAGED_DATABASE",
            fault: "user",
            message: "Ledger takes no members from Billing.",
          },
        ],
      }),
  ],
  ["decl:lib/badge#Badge", "src/lib/badge.tsx", () => new Promise(() => {})],
];
const REPAIR_GRAPH: ApplicationProjectionGraphReplyV1 = {
  ...GRAPH,
  areaDiagnostics: REPAIR_OUTCOMES.map(([node, path]) => ({
    code: "KST_AREA_INCONSISTENT",
    reason: "member-tag",
    nodes: [node],
    paths: [path],
    repair: {
      id: "apply-application-operation",
      params: { operation: "member.tag", node, area: "billing" },
    },
  })),
};
const writtenNode = (request: ApplicationProjectionWriteRequestV1): unknown =>
  (request.operations[0] as { readonly node?: unknown } | undefined)?.node;

/** A repair's states, row by row: stale, unknown with Retry, confirm, refused, and saving. */
export const RepairStates: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={{
        ...fixtureChannel(() => ({ kind: "served", value: REPAIR_GRAPH })),
        write: (request) =>
          REPAIR_OUTCOMES.find(([node]) => node === writtenNode(request))?.[2]() ??
          Promise.resolve(NOTHING_SAVED),
      }}
    />
  ),
  play: async () => {
    // One save at a time: the next Tag button is enabled once the one before has settled.
    for (let at = 0; at < REPAIR_OUTCOMES.length; at += 1)
      await clickWhen(
        () =>
          [
            ...(document
              .querySelectorAll("[data-projection-repair]")
              [at]?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
          ].find((button) => button.textContent?.startsWith("Tag ")),
        `repair ${String(at + 1)}`,
      );
  },
};

/** A use's definition still reading (Entry), and one whose read failed, with Retry (Badge). */
export const StructureRowStates: StoryObj<typeof meta> = {
  render: () => (
    <Tab
      channel={{
        ...POPULATED(),
        read: (request) =>
          request.node === "decl:ledger#Entry"
            ? new Promise(() => {})
            : request.node === "decl:lib/badge#Badge"
              ? Promise.resolve({
                  kind: "refused",
                  diagnostics: [
                    {
                      code: "KST_HISTORY_REQUEST_INVALID",
                      fault: "user",
                      message: "The detail read timed out.",
                    },
                  ],
                })
              : POPULATED().read(request),
      }}
    />
  ),
  play: async () => {
    await clickWhen(outlineRow("Invoice"), "Invoice");
    for (const name of ["Entry", "Badge"])
      await clickWhen(
        () =>
          document.querySelector<HTMLElement>(
            `[data-projection-structure-tree] button[aria-label="Expand ${name}"]`,
          ),
        `${name}'s toggle`,
      );
  },
};

// The Structure view on a fixture `ProjectionStructureActions` over Invoice's tree as the panel
// builds it, Badge selected: the drop, Move to and select-mode states that need a page or a drag.
const cast = <T,>(value: unknown): T => value as T;
const INVOICE_NODE = "decl:billing/invoice#Invoice" as ApplicationNodeIdV1;
const STRUCTURE = buildProjectionStructureV1({
  index: indexProjectionGraph(GRAPH.graph),
  roots: [INVOICE_NODE],
  read: (node) => {
    const row = ROWS.find((item) => item.id === node);
    return row && { phase: "ready", detail: detailOf(row), more: "idle" };
  },
  expanded: new Set(),
});
const VISIBLE = projectionStructureVisibleRowsV1(STRUCTURE);
const rowOf = (label: string) => VISIBLE.find((row) => row.label.text === label)!;

function Structure(props: {
  /** The drop shown, on the row labelled `on`. */
  readonly drop?: Omit<StructureDragIndicatorV1, "row" | "status"> & { readonly on: string };
  readonly choosing?: boolean;
  readonly selecting?: boolean;
}) {
  const selectionOf = (row: ProjectionStructureRowV1) => ({
    ...PROJECTION_NO_STRUCTURE_SELECTION_V1,
    selection: { row, rendered: null, bases: { graph: null, page: "story" }, serial: 1 },
  });
  const [selection, setSelection] = createSignal(selectionOf(rowOf("Badge")), {
    ownedWrite: true,
  });
  // Up and Down only: enough to move the selection, or Move to's cursor.
  const key: ProjectionStructureActions["key"] = (pressed, cursor) => {
    const at = VISIBLE.findIndex(
      (row) => row.key === (cursor?.at ?? selection().selection?.row.key),
    );
    const next = VISIBLE[pressed === "ArrowDown" ? at + 1 : pressed === "ArrowUp" ? at - 1 : -1];
    if (next === undefined) return false;
    if (cursor) cursor.to(next);
    else setSelection(selectionOf(next));
    return true;
  };
  const actions = cast<ProjectionStructureActions>({
    roots: () => ({ source: "page", nodes: [INVOICE_NODE] }),
    structure: () => STRUCTURE,
    visible: () => VISIBLE,
    join: () => null,
    selection,
    isExpanded: () => false,
    select: (row: ProjectionStructureRowV1) => setSelection(selectionOf(row)),
    parent: () => undefined,
    key,
    selecting: () => props.selecting === true,
  });
  const drop = props.drop;
  const drag: StructureViewDragV1 | undefined = drop && {
    treePress: () => {},
    indicator: () => ({
      ...drop,
      row: rowOf(drop.on).key,
      status: drop.tone === "target" ? "ok" : "refused",
    }),
    pointer: () => null,
  };
  return (
    <div
      class="min-h-0 space-y-3 overflow-y-auto bg-sidebar p-3 text-sidebar-foreground font-sans"
      style={{ width: "520px" }}
    >
      <StructureView
        store={cast({ retryDetail: () => {} })}
        actions={actions}
        moves={cast({
          moveTo: () => (props.choosing ? { phase: "choosing" } : null),
          chooseDestination: () => false,
          cancelMoveTo: () => false,
        })}
        drag={drag}
      />
    </div>
  );
}

/** Badge dragged before the footer: a line above the row, in the colour of a drop that saves. */
export const StructureDropBefore: StoryObj<typeof meta> = {
  render: () => (
    <Structure
      drop={{
        on: "footer",
        position: "before",
        line: "before",
        tone: "target",
        label: "Before <footer>",
      }}
    />
  ),
};

/** Badge dragged after the heading, where the check refused it: the line in the muted tone. */
export const StructureDropAfter: StoryObj<typeof meta> = {
  render: () => (
    <Structure
      drop={{
        on: "h2",
        position: "after",
        line: "after",
        tone: "candidate",
        label: "Not here: KST_RESET_MANAGED_DATABASE: The heading takes no element after it here.",
      }}
    />
  ),
};

/** Badge dragged into the footer: the row ringed. */
export const StructureDropInto: StoryObj<typeof meta> = {
  render: () => (
    <Structure
      drop={{ on: "footer", position: "last", tone: "target", label: "Inside <footer>, last" }}
    />
  ),
};

/** Move to is choosing: the tree has the focus, and Down twice moved its cursor to the footer. */
export const StructureMoveToChoosing: StoryObj<typeof meta> = {
  render: () => <Structure choosing />,
  play: async () => {
    const tree = () => document.querySelector<HTMLElement>("[data-projection-structure-tree]");
    // A click on the tree's box focuses it; then a key at a time, as typed.
    await clickWhen(tree, "the tree");
    for (let step = 0; step < 2; step += 1) {
      tree()!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
};

/** Select mode on: the note on what a click on the page does while Pick is on. */
export const StructureSelectMode: StoryObj<typeof meta> = {
  render: () => <Structure selecting />,
};
