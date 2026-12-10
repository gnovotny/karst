import { describe, expect, test } from "vitest";
import {
  admitNativeSolidDataOperationsArtifact,
  nativeSolidDataOperationsEntryBytesOf,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsServingBytesV1,
  type NativeSolidDataOperations,
} from "@karst/atlas";
import { nativeDataModulePartsV1 } from "../src/native-data-module-parts.js";
import { createServerAnalysisRetentionV1 } from "../src/server-analysis-retention.js";

const operations = (
  aVersion: string,
  bVersion = "b1",
  includeB = true,
): NativeSolidDataOperations => {
  const serverReferences = [["a", aVersion], ...(includeB ? [["b", bVersion]] : [])].map(
    ([name, version]) => ({
      serverReferenceId: `ref:${name}:${version}`,
      transport: "operation" as const,
      callableId: `app/${name}.ts#save`,
      declarationId: `decl:${name}`,
      callableVersion: version!,
      modulePath: `app/${name}.ts`,
      exportName: "save",
    }),
  );
  return {
    revision: 5,
    serverReferences,
    queries: [],
    actions: [],
    reads: [],
    activeView: [],
    router: {
      rootRouteId: "root",
      routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: [] }],
    },
    routes: [{ routeId: "root", pathContract: "/" }],
    exports: serverReferences.map((row) => ({
      side: "server" as const,
      modulePath: row.modulePath,
      exportName: row.exportName,
      projectionId: row.serverReferenceId,
    })),
  };
};

describe("native data module contributions", () => {
  test("reuses admitted rows and their encodings, invalidates joins, and drops deleted modules", () => {
    const retention = createServerAnalysisRetentionV1();
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    const build = (aVersion: string, bVersion = "b1", includeB = true) => {
      const value = operations(aVersion, bVersion, includeB);
      const frame = retention.frame({
        modules: new Map([
          ["app/a.ts", aVersion],
          ["app/b.ts", "b1"],
          ["app/App.tsx", "app1"],
        ]),
        context: "context",
        affected: new Set(["app/a.ts", "app/b.ts"]),
      });
      const parts = nativeDataModulePartsV1({
        operations: value,
        frame,
        routeOwners: new Map([["root", "app/App.tsx"]]),
        actionOwners: new Map(),
        readOwners: new Map(),
      });
      const artifact = admitNativeSolidDataOperationsArtifact(parts.operations, parts.ownerOf);
      parts.retain(artifact);
      frame.finish(["app/a.ts", "app/b.ts", "app/App.tsx"]);
      return artifact;
    };
    try {
      const first = build("a1");
      const issued = nativeSolidDataOperationsEntryBytesOf(first);
      expect(decodeNativeSolidDataOperations(issued)).toBe(first.operations);
      issued[0] = 0;
      expect(() => decodeNativeSolidDataOperations(issued)).toThrow(
        "KST_DATA_OPERATION_ARTIFACT_INVALID",
      );
      counts.clear();
      const next = build("a2");
      expect(next.operations.serverReferences[1]).toBe(first.operations.serverReferences[1]);
      expect(counts.get("program.native-data-module-part.encoded")).toBe(1);
      expect(counts.get("program.native-data-module-part.reused")).toBe(2);
      const firstPieces = nativeSolidDataOperationsPiecesV1(
        nativeSolidDataOperationsEntryBytesOf(first),
      );
      const nextPieces = nativeSolidDataOperationsPiecesV1(
        nativeSolidDataOperationsEntryBytesOf(next),
      );
      expect(nextPieces[0]).toBe(firstPieces[0]);
      expect(nextPieces[1]).not.toBe(firstPieces[1]);
      expect(nextPieces[2]).toBe(firstPieces[2]);
      expect(counts.get("program.native-data-module-part.hashed.bytes")).toBe(
        nextPieces[1]!.bytes.length,
      );
      counts.clear();
      build("a2");
      expect(counts.get("program.native-data-module-part.encoded") ?? 0).toBe(0);
      expect(counts.get("program.native-data-module-part.hashed.bytes") ?? 0).toBe(0);
      expect(
        decodeNativeSolidDataOperations(
          nativeSolidDataOperationsServingBytesV1(nativeSolidDataOperationsEntryBytesOf(next)),
        ),
      ).toEqual(admitNativeSolidDataOperationsArtifact(operations("a2")).operations);
      const changedJoin = build("a2", "b2");
      expect(changedJoin.operations.serverReferences[1]).not.toBe(
        next.operations.serverReferences[1],
      );
      expect(changedJoin.operations.serverReferences[1]?.callableVersion).toBe("b2");
      const removed = build("a2", "b2", false);
      expect(removed.operations.serverReferences).toHaveLength(1);
      expect(removed.operations.exports).toHaveLength(1);
    } finally {
      delete global.__karstWorkSinkV1;
    }
  });
});
