/** Module contributions to native data admission and encoding; cross-module checks stay at admission. */
import { isDeepStrictEqual } from "node:util";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  nativeSolidDataOperationsOf,
  type AdmittedNativeSolidDataOperationsArtifact,
  type NativeSolidDataOperations,
} from "@karst/atlas";
import type { ServerAnalysisFrameV1 } from "./server-analysis-retention";

const FAMILIES = [
  "serverReferences",
  "queries",
  "actions",
  "routes",
  "reads",
  "activeView",
  "exports",
  "optimisticMappings",
  "routerRoutes",
] as const;
type Family = (typeof FAMILIES)[number];
type ModulePart = Readonly<
  { [K in Exclude<Family, "routerRoutes">]: NonNullable<NativeSolidDataOperations[K]> } & {
    routerRoutes: NativeSolidDataOperations["router"]["routes"];
  }
>;
type MutablePart = { [K in Family]: Array<ModulePart[K][number]> };
/** An artifact's rows by owning module path, as `native-data-rows` parts retain them. */
export type NativeDataModulePartsV1 = ReadonlyMap<string, ModulePart>;

const PART_NAME = "native-data-rows";
const partBytes = (part: ModulePart): number =>
  128 + FAMILIES.reduce((size, family) => size + part[family].length * 256, 0);

/**
 * Retain again each part of an artifact a frame reuses whole whose module's retained part no
 * longer holds (its module changed): the next assembly then reuses its rows' identity, as it
 * would had this frame assembled the same artifact.
 */
export function retainNativeDataModulePartsV1(
  frame: ServerAnalysisFrameV1,
  parts: NativeDataModulePartsV1,
): void {
  for (const [path, part] of parts) {
    if (frame.reuse<ModulePart>(path, PART_NAME, "") !== undefined) continue;
    frame.assembled(path, PART_NAME, "", { value: part, bytes: partBytes(part) });
  }
}

export function nativeDataModulePartsV1(
  input: Readonly<{
    operations: NativeSolidDataOperations;
    frame?: ServerAnalysisFrameV1;
    routeOwners: ReadonlyMap<string, string>;
    actionOwners: ReadonlyMap<string, string>;
    readOwners: ReadonlyMap<string, string>;
  }>,
): Readonly<{
  operations: NativeSolidDataOperations;
  ownerOf(family: Family, row: object): string;
  retain(artifact: AdmittedNativeSolidDataOperationsArtifact): NativeDataModulePartsV1;
}> {
  const pathOfOwner = (owner: string) => {
    const separator = owner.lastIndexOf("#");
    return separator < 0 ? owner : owner.slice(0, separator);
  };
  const reads = new Map(
    input.operations.reads.map((row) => [
      row.queryUseSiteId,
      input.readOwners.get(row.queryUseSiteId) ?? pathOfOwner(row.ownerId),
    ]),
  );
  const ownerOf = (family: Family, row: object): string => {
    const fields = row as Record<string, string>;
    if (family === "actions") return input.actionOwners.get(fields.actionProjectionId!) ?? "";
    if (family === "optimisticMappings")
      return input.actionOwners.get(fields.actionProjectionId!) ?? "";
    if (family === "routes" || family === "routerRoutes")
      return input.routeOwners.get(fields.routeId!) ?? "";
    if (family === "reads") return reads.get(fields.queryUseSiteId!) ?? "";
    if (family === "activeView") return reads.get(fields.queryUseSiteId!) ?? "";
    return fields.modulePath!;
  };
  const keyOf = (family: Family, row: object): string => {
    const fields = row as Record<string, string>;
    switch (family) {
      case "serverReferences":
        return fields.serverReferenceId!;
      case "queries":
        return fields.queryId!;
      case "actions":
        return fields.actionProjectionId!;
      case "routes":
      case "routerRoutes":
        return fields.routeId!;
      case "reads":
        return fields.queryUseSiteId!;
      case "activeView":
        return JSON.stringify([fields.leafRouteId, fields.queryUseSiteId]);
      case "exports":
        return JSON.stringify([
          fields.side,
          fields.modulePath,
          fields.exportName,
          fields.projectionId,
        ]);
      case "optimisticMappings":
        return fields.mappingSiteId!;
    }
  };
  const split = (operations: NativeSolidDataOperations): ReadonlyMap<string, ModulePart> => {
    const modules = new Map<string, MutablePart>();
    for (const family of FAMILIES) {
      const rows =
        family === "routerRoutes" ? operations.router.routes : (operations[family] ?? []);
      for (const row of rows) {
        const path = ownerOf(family, row);
        let part = modules.get(path);
        if (part === undefined) {
          part = {
            serverReferences: [],
            queries: [],
            actions: [],
            routes: [],
            reads: [],
            activeView: [],
            exports: [],
            optimisticMappings: [],
            routerRoutes: [],
          };
          modules.set(path, part);
        }
        const bucket: object[] = part[family];
        bucket.push(row);
      }
    }
    for (const part of modules.values()) {
      for (const family of FAMILIES)
        Object.freeze(
          part[family].sort((left, right) =>
            canonicalBytewiseCompare(keyOf(family, left), keyOf(family, right)),
          ),
        );
      Object.freeze(part);
    }
    return modules;
  };
  const parts = split(input.operations);
  const current = new Map<string, ModulePart>();
  const changed = new Set<string>();
  for (const [path, part] of parts) {
    const prior = input.frame?.reuse<ModulePart>(path, PART_NAME, "");
    // The complete row value also covers joins such as a callable version or route ancestry that
    // can change while this module's own NF stays equal. Never reuse an equal-NF stale join.
    if (prior !== undefined && isDeepStrictEqual(prior, part)) current.set(path, prior);
    else {
      current.set(path, part);
      changed.add(path);
    }
  }
  const rows = <F extends Family>(family: F): ModulePart[F] =>
    [...current.values()].flatMap((part) => part[family] as readonly object[]) as ModulePart[F];
  const operations: NativeSolidDataOperations = {
    revision: input.operations.revision,
    serverReferences: rows("serverReferences"),
    queries: rows("queries"),
    actions: rows("actions"),
    routes: rows("routes"),
    reads: rows("reads"),
    activeView: rows("activeView"),
    exports: rows("exports"),
    optimisticMappings: rows("optimisticMappings"),
    router: { rootRouteId: input.operations.router.rootRouteId, routes: rows("routerRoutes") },
  };
  return Object.freeze({
    operations,
    ownerOf,
    retain(artifact: AdmittedNativeSolidDataOperationsArtifact): NativeDataModulePartsV1 {
      // Retain the atlas owner's detached rows, whose identity lets later admission and encoding
      // reuse their local checks and bytes. The complete artifact still checks every cross-row join.
      const admitted = split(nativeSolidDataOperationsOf(artifact));
      for (const [path, part] of admitted) {
        if (!changed.has(path)) continue;
        input.frame?.assembled(path, PART_NAME, "", { value: part, bytes: partBytes(part) });
      }
      return admitted;
    },
  });
}
