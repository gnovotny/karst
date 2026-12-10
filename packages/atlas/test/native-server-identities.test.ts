import { describe, expect, it } from "vitest";
import {
  admitNativeServerIdentitiesV1,
  nativeCallableKeyOf,
  nativeServerIdentitiesV1,
  nativeServerReferenceIdOf,
  type NativeSolidDataOperations,
} from "../src/index";

/** One release's native data, with `version` standing for the server bodies it was built from. */
function release(version: string): NativeSolidDataOperations {
  const reference = (callableId: string, transport: "operation" | "query") => ({
    serverReferenceId: nativeServerReferenceIdOf({
      callableId,
      callableVersion: `${callableId}@${version}`,
      transport,
      activationId: "activation",
    }),
    transport,
    callableId,
    declarationId: `${callableId}-decl`,
    callableVersion: `${callableId}@${version}`,
    modulePath: "data.ts",
    exportName: callableId,
  });
  const load = reference("load", "query");
  const save = reference("save", "operation");
  return {
    revision: 5,
    serverReferences: [load, save],
    queries: [
      {
        queryId: "query",
        queryVersion: `query@${version}`,
        declarationId: "query-decl",
        sourceServerReferenceId: load.serverReferenceId,
        routerKey: "tasks",
        modulePath: "query.ts",
        exportName: "tasks",
      },
    ],
    actions: [
      {
        actionProjectionId: "action:save",
        declarationSiteId: "site:save",
        serverReferenceId: save.serverReferenceId,
      },
    ],
    router: {
      rootRouteId: "root",
      routes: [
        { routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: ["use"] },
      ],
    },
    routes: [{ routeId: "root", pathContract: "/" }],
    reads: [
      {
        queryUseSiteId: "use",
        ownerId: "App",
        occurrence: "read",
        queryId: "query",
        queryVersion: `query@${version}`,
        ownerRouteIds: ["root"],
        settlement: "active-key",
        arguments: [],
      },
    ],
    activeView: [{ leafRouteId: "root", queryUseSiteId: "use" }],
    exports: [],
  };
}

/** The table with every per-release value (reference ids and query versions) removed. */
function sourceFields(table: ReturnType<typeof nativeServerIdentitiesV1>) {
  return {
    callables: table.callables.map((row) => row.callableKey),
    actions: table.actions.map((row) => [row.actionProjectionId, row.declarationSiteId]),
    queries: table.queries.map((row) => [row.queryId, row.routerKey, row.declarationId]),
    routes: table.routes.map((route) => ({
      leafRouteId: route.leafRouteId,
      reads: route.reads.map((read) => [read.queryUseSiteId, read.queryId, read.settlement]),
    })),
  };
}

describe("server identity table", () => {
  it("keeps callable keys across a body edit and changes only per-release fields", () => {
    const before = nativeServerIdentitiesV1(release("v1"));
    const after = nativeServerIdentitiesV1(release("v2"));
    expect(nativeCallableKeyOf({ callableId: "save", transport: "operation" })).toBe(
      nativeCallableKeyOf({ callableId: "save", transport: "operation" }),
    );
    expect(nativeCallableKeyOf({ callableId: "save", transport: "operation" })).not.toBe(
      nativeCallableKeyOf({ callableId: "save", transport: "query" }),
    );
    expect(sourceFields(after)).toEqual(sourceFields(before));
    expect(after.callables.map((row) => row.serverReferenceId)).not.toEqual(
      before.callables.map((row) => row.serverReferenceId),
    );
    expect(after.actions[0]!.serverReferenceId).not.toBe(before.actions[0]!.serverReferenceId);
    expect(after.queries[0]!.queryVersion).not.toBe(before.queries[0]!.queryVersion);
    expect(after.queries[0]!.sourceServerReferenceId).not.toBe(
      before.queries[0]!.sourceServerReferenceId,
    );
    const save = after.callables.find(
      (row) =>
        row.callableKey === nativeCallableKeyOf({ callableId: "save", transport: "operation" }),
    );
    expect(save?.serverReferenceId).toBe(after.actions[0]!.serverReferenceId);
  });

  it("admits its own table after a wire round trip", () => {
    const table = nativeServerIdentitiesV1(release("v1"));
    expect(admitNativeServerIdentitiesV1(JSON.parse(JSON.stringify(table)))).toEqual(table);
  });
});
