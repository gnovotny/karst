import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  admitNativeSolidDataOperations,
  decodeNativeSolidDataOperations,
  encodeNativeSolidDataOperations,
} from "@karst/atlas";
import { assembleNativeSolidDataOperations } from "../src/native-solid-data-artifact";
import { deriveNativeRouterTreeFromWitness } from "../src/native-router-tree";
import { deriveProject } from "../src/project-derive";

test("one authored server callable retains distinct action and query authority at one binding", async () => {
  const source = readFileSync(
    new URL("./fixtures/dual-server-transport/App.tsx.txt", import.meta.url),
    "utf8",
  );
  const project = await deriveProject([{ path: "src/App.tsx", source }], {
    routing: undefined,
    artifactPins: { programId: "program:dual-role", activationId: "activation:dual-role" },
  });
  const assembled = assembleNativeSolidDataOperations({
    operationReferences: project.nativeServerReferences!,
    queryReferences: project.nativeRouterQueryReferences!.serverReferences,
    queryCensus: project.nativeRouterQueries!,
    routerTree: deriveNativeRouterTreeFromWitness({
      witness: project.nativeSolidDataCompileWitness!,
      generatedRootEntrySlot: "src/App.tsx#App",
    }),
    routerActions: project.nativeRouterActions!,
  });
  const operations = assembled.operations;
  const refs = operations.serverReferences;
  expect(refs.map((row) => row.transport)).toEqual(["operation", "query"]);
  expect(new Set(refs.map((row) => row.serverReferenceId)).size).toBe(2);
  expect(new Set(refs.map((row) => row.callableId))).toEqual(new Set(["src/App.tsx#inspectSlot"]));
  const rows = operations.exports.filter((row) => row.exportName === "inspectSlot");
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.projectionId).sort()).toEqual(
    refs.map((row) => row.serverReferenceId).sort(),
  );
  expect(decodeNativeSolidDataOperations(encodeNativeSolidDataOperations(operations))).toEqual(
    operations,
  );
  // Module parts follow producer ownership, which only the assembled value carries; a plain copy
  // takes the value-only partition. Compare two plain values to isolate input-order canonicality.
  expect(
    encodeNativeSolidDataOperations({ ...operations, exports: [...operations.exports].reverse() }),
  ).toEqual(encodeNativeSolidDataOperations({ ...operations }));
  expect(() =>
    admitNativeSolidDataOperations({ ...operations, exports: [...operations.exports, rows[0]] }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "duplicate-export",
    }),
  );
  expect(() =>
    admitNativeSolidDataOperations({
      ...operations,
      exports: operations.exports
        .map((row) =>
          row.projectionId === refs[1]!.serverReferenceId ? { ...row, side: "client" } : row,
        )
        .concat({ ...rows[0]!, side: "client" }),
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "duplicate-export",
    }),
  );
  expect(() =>
    admitNativeSolidDataOperations({
      ...operations,
      exports: operations.exports.map((row) =>
        row.projectionId === operations.queries[0]!.queryId
          ? { ...row, exportName: "inspectSlot" }
          : row,
      ),
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "duplicate-export",
    }),
  );
  expect(() =>
    admitNativeSolidDataOperations({
      ...operations,
      serverReferences: refs.map((row) =>
        row.transport === "query" ? { ...row, callableId: "anotherCallable" } : row,
      ),
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "duplicate-export",
    }),
  );
  expect(() =>
    admitNativeSolidDataOperations({
      ...operations,
      serverReferences: refs.map((row) =>
        row.transport === "query" ? { ...row, exportName: "anotherBinding" } : row,
      ),
    }),
  ).toThrow(
    expect.objectContaining({
      code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
      reason: "duplicate-export",
    }),
  );
});
