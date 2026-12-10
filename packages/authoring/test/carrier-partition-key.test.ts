/**
 * The carrier partition key (`carrierPartitionKeyOfV1`): each component's change must change its
 * half of the key (a key that drops a component fails its case here). The provider walks in
 * `project-owner-provider.test.ts` compare each step's key with a cold opening's.
 */
import { describe, expect, test } from "vitest";

import type { ClaimPartitionNativeInputsV1 } from "@karst/client-compiler/session-compile";

import { carrierPartitionKeyOfV1, type CarrierKeyRowsV1 } from "../src/client-revision-core.js";

/** `value` frozen all the way down, as producers hand components on. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of value instanceof Map ? value.values() : Object.values(value))
      deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const planInput = (queryId: string) => ({
  file: { path: "app/main.tsx", nf: { id: "b3:main" }, imports: [] },
  fileRouteModule: false,
  resolvedImports: [],
  wrapOnlyTargets: [],
  serverExports: [],
  directiveReferences: [],
  managedActionRoots: [],
  queryReferences: [
    {
      querySiteId: "site-1",
      queryId,
      exportName: "q",
      routerKey: "q",
      contract: { arguments: "string", result: "string" },
    },
  ],
  censusQueryNames: [],
  censusSourceNames: [],
  routeComponentSlots: [],
  routerInitializerSlot: undefined,
  entityNames: [],
});

/** A carrier's native projection, built fresh on every call. */
function nativeOf(): ClaimPartitionNativeInputsV1 {
  return deepFreeze({
    tree: {
      emission: { owner: "app/main.tsx#Router", syntheticRoot: false, components: [] },
      routes: [{ routeId: "r-a", path: "/a" }],
    },
    entryCarrier: "app/main.tsx#App",
    planInputs: new Map([["app/main.tsx", planInput("q-1")]]),
    queryReadPlans: [{ ownerSlot: "app/main.tsx#App", queryUseSiteId: "use-1", queryId: "q-1" }],
    activeKeyDelivery: { revision: 1, reads: [{ queryUseSiteId: "use-1", queryId: "q-1" }] },
    singleFlightPublication: { revision: 2, routerSlot: "app/main.tsx#Router" },
    actionEmission: { occurrenceIds: ["occ-1"], uses: [{ ownerSlot: "app/main.tsx#App" }] },
  }) as unknown as ClaimPartitionNativeInputsV1;
}

/** A carrier's other keyed rows, built fresh on every call. */
function rowsOf(): CarrierKeyRowsV1 {
  return deepFreeze({
    nfId: "b3:main",
    entry: "app/main.tsx#App",
    resolvedProjectSpecifiers: [
      {
        importerPath: "app/main.tsx",
        routedSpecifier: "./page",
        targetPath: "app/page.tsx",
        targetModuleId: "b3:page",
        exports: [{ authored: "Page", targetSlot: "app/page.tsx#Page", placement: "wrap" }],
      },
    ],
    admittedEntityNames: ["task"],
    nativeEvidence: { queries: true, actions: true, routes: true, serverFunctions: false },
    nativeTargetPaths: ["app/page.tsx"],
    interpretedSlots: new Set(["app/main.tsx#App"]),
    generatedOwners: "current",
    entryOwner: "current",
    compileUiServer: false,
  }) as unknown as CarrierKeyRowsV1;
}

/** Each native component's change; the design's names in brackets. */
const NATIVE_CHANGES: Record<
  keyof ClaimPartitionNativeInputsV1,
  (native: ClaimPartitionNativeInputsV1) => unknown
> = {
  tree: (native) => ({ ...native, tree: { ...native.tree!, routes: [] } }),
  entryCarrier: (native) => ({ ...native, entryCarrier: "app/main.tsx#Other" }),
  // [query references] a module's native query rows.
  planInputs: (native) => ({
    ...native,
    planInputs: new Map([["app/main.tsx", planInput("q-2")]]),
  }),
  // [native queries] the owner's census read plans.
  queryReadPlans: (native) => ({
    ...native,
    queryReadPlans: [{ ...native.queryReadPlans![0]!, queryUseSiteId: "use-2" }],
  }),
  // [data operations] the owner's delivery rows and the publication.
  activeKeyDelivery: (native) => ({
    ...native,
    activeKeyDelivery: { revision: 1, reads: [] },
  }),
  singleFlightPublication: (native) => ({
    ...native,
    singleFlightPublication: { revision: 2, routerSlot: "app/routes.tsx#Router" },
  }),
  // [actions] the owner's Router action uses.
  actionEmission: (native) => ({
    ...native,
    actionEmission: { occurrenceIds: ["occ-2"], uses: native.actionEmission!.uses },
  }),
};

/** Each other keyed row's change; the design's names in brackets. */
const ROW_CHANGES: Record<keyof CarrierKeyRowsV1, (rows: CarrierKeyRowsV1) => unknown> = {
  nfId: (rows) => ({ ...rows, nfId: "b3:main-2" }),
  entry: (rows) => ({ ...rows, entry: "app/main.tsx#Main" }),
  // [resolved specifiers by importer] a target slot moves.
  resolvedProjectSpecifiers: (rows) => ({
    ...rows,
    resolvedProjectSpecifiers: [
      {
        ...rows.resolvedProjectSpecifiers[0]!,
        exports: [{ authored: "Page", targetSlot: "app/other.tsx#Page", placement: "wrap" }],
      },
    ],
  }),
  // [entity names]
  admittedEntityNames: (rows) => ({ ...rows, admittedEntityNames: ["task", "note"] }),
  nativeEvidence: (rows) => ({
    ...rows,
    nativeEvidence: { ...rows.nativeEvidence, actions: false },
  }),
  nativeTargetPaths: (rows) => ({ ...rows, nativeTargetPaths: [] }),
  interpretedSlots: (rows) => ({ ...rows, interpretedSlots: undefined }),
  generatedOwners: (rows) => ({ ...rows, generatedOwners: "unchanged" }),
  entryOwner: (rows) => ({ ...rows, entryOwner: "unchanged" }),
  compileUiServer: (rows) => ({ ...rows, compileUiServer: true }),
};

describe("carrier partition key", () => {
  const base = carrierPartitionKeyOfV1(nativeOf(), rowsOf());

  test.each(Object.entries(NATIVE_CHANGES))(
    "a change of the native component %s changes `native` only",
    (_name, change) => {
      const key = carrierPartitionKeyOfV1(
        deepFreeze(change(nativeOf())) as ClaimPartitionNativeInputsV1,
        rowsOf(),
      );
      expect(key.native).not.toBe(base.native);
      expect(key.rows).toBe(base.rows);
    },
  );

  test.each(Object.entries(ROW_CHANGES))(
    "a change of the keyed row %s changes `rows` only",
    (_name, change) => {
      const key = carrierPartitionKeyOfV1(
        nativeOf(),
        deepFreeze(change(rowsOf())) as CarrierKeyRowsV1,
      );
      expect(key.rows).not.toBe(base.rows);
      expect(key.native).toBe(base.native);
    },
  );

  test("a target's module id is not keyed: an edit of an imported page keeps the key", () => {
    const rows = rowsOf();
    const key = carrierPartitionKeyOfV1(nativeOf(), {
      ...rows,
      resolvedProjectSpecifiers: [
        { ...rows.resolvedProjectSpecifiers[0]!, targetModuleId: "b3:page-2" },
      ],
    });
    expect(key).toEqual(base);
  });
});
