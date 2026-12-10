/** A small projection graph for the Projection tab's model, store and channel tests. */
import type {
  ApplicationAreaDiagnosticV1,
  ApplicationEdgeV1,
  ApplicationGraphV1,
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { ApplicationProjectionGraphReplyV1 } from "../src/projection-protocol";

export const selectorOf = (seq: number) =>
  ({
    acceptedRevisionId: `apr2_b3:${seq.toString(16).padStart(32, "a")}`,
    acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
  }) as const;

export const basisOf = (seq: number): SourceTargetBasisV1 => ({
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: selectorOf(seq) as never,
    head: { sessionId: "s", walEpoch: "e", seq, projectId: `npr2_b3:${"c".repeat(32)}` } as never,
    derivationContextId: `dc1_b3:${"d".repeat(32)}` as never,
  },
});

const area = (slug: string, name: string, memberCount = 0): ApplicationRowV1 => ({
  id: `area:${slug}`,
  kind: "area",
  name,
  memberCount,
});

// billing ⊃ ledger; customers and customer are a typo apart; `Badge` saw two areas.
export const ROWS: readonly ApplicationRowV1[] = [
  area("billing", "Billing", 4),
  area("ledger", "Ledger", 1),
  area("customers", "Customers", 3),
  area("customer", "customer", 1),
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
  { id: "decl:customer#Card", kind: "component", name: "Card", area: "customer" },
  {
    id: "decl:customer#cardStyle",
    kind: "code",
    name: "cardStyle",
    declaration: "value",
    area: "customer",
    areaInferred: { rule: "use-closure", via: ["decl:customer#Card"] },
  },
  { id: "decl:app#App", kind: "component", name: "App" },
  {
    id: "decl:lib/badge#Badge",
    kind: "component",
    name: "Badge",
    areaCandidates: ["customers", "billing"],
  },
];

export const EDGES: readonly ApplicationEdgeV1[] = [
  { kind: "contains", from: "area:billing", to: "area:ledger" },
  { kind: "renders", from: "decl:app#App", to: "decl:billing/invoice#Invoice" },
  { kind: "uses", from: "decl:billing/invoice#Invoice", to: "decl:billing/invoice#total" },
  { kind: "uses", from: "decl:billing/invoice#Invoice", to: "decl:billing/invoice#InvoiceProps" },
];

const operation = (params: Record<string, unknown>) =>
  ({
    id: "apply-application-operation",
    params,
  }) as unknown as ApplicationAreaDiagnosticV1["repair"];
export const DIAGNOSTICS: readonly ApplicationAreaDiagnosticV1[] = [
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "malformed-record",
    nodes: [],
    paths: ["src/areas/bad.ts"],
    repair: { id: "edit-area-record-by-hand", params: { path: "src/areas/bad.ts" } },
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "invalid-slug",
    nodes: [],
    paths: ["src/lib/badge.tsx"],
    repair: operation({ operation: "member.tag", module: "lib/badge" }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "near-duplicate-slug",
    nodes: ["area:customer", "area:customers"],
    repair: operation({ operation: "member.move", area: "customers" }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "unknown-parent",
    nodes: ["area:billing"],
    repair: operation({ operation: "area.update", area: "billing" }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "parent-cycle",
    nodes: ["area:customer", "area:customers"],
    repair: operation({ operation: "area.update", area: "customers", parent: null }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "conflicting-tags",
    nodes: ["decl:lib/badge#Badge"],
    repair: operation({ operation: "member.move", node: "decl:lib/badge#Badge" }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "member-tag",
    nodes: ["decl:app#App"],
    paths: ["src/app.tsx"],
    repair: operation({ operation: "member.tag", node: "decl:app#App", area: "billing" }),
  },
  {
    code: "KST_AREA_INCONSISTENT",
    reason: "member-tag",
    nodes: ["decl:lib/badge#Badge"],
    paths: ["src/lib/badge.tsx"],
    repair: operation({ operation: "member.tag", node: "decl:lib/badge#Badge" }),
  },
];

export const graphOf = (
  seq: number,
  rows: readonly ApplicationRowV1[] = ROWS,
  edges: readonly ApplicationEdgeV1[] = EDGES,
): ApplicationGraphV1 => ({
  basis: basisOf(seq),
  rows,
  edges,
  modules: {
    "billing/invoice": "src/billing/invoice.tsx",
    "lib/badge": "src/lib/badge.tsx",
    app: "src/app.tsx",
  },
});

export const graphReply = (
  seq: number,
  over: {
    rows?: readonly ApplicationRowV1[];
    diagnostics?: readonly ApplicationAreaDiagnosticV1[];
  } = {},
): ApplicationProjectionGraphReplyV1 => ({
  revision: 1,
  outcome: "graph",
  basis: basisOf(seq),
  graph: graphOf(seq, over.rows),
  areaDiagnostics: over.diagnostics ?? DIAGNOSTICS,
});

/** The fields the panel's node read requests; a continuation repeats them. */
export const PANEL_LISTS = { elements: true, values: true, locals: true, fills: true } as const;

export const detailOf = (
  node: ApplicationNodeIdV1,
  edges: readonly ApplicationEdgeV1[],
  cursor?: string,
): ApplicationNodeDetailV1 => ({
  outcome: "read",
  node: ROWS.find((row) => row.id === node)!,
  edges,
  sites: [],
  ...(cursor === undefined ? {} : { continuation: { node, ...PANEL_LISTS, cursor } }),
});
