import type { EntityStatement } from "@karst/nf-core";
import { entityProjectionView, projectShape } from "@karst/db/shape";

import { AUTHORED_ARGUMENT_PROJECTION_VERSION } from "../../src/residue-arguments.js";
import { protectedSchemaModule } from "./nf.js";

export const NATIVE_DB_CAPABILITY_MODULE =
  'import { createCapabilityNamespace } from "../runtime.js";\nexport const DB = createCapabilityNamespace(["db"]);\n';

/** Explicit authored-argument projection metadata the publisher stamps on module routes. */
export function nativeModuleProjection(params: readonly string[] = []): {
  readonly params: readonly string[];
  readonly projectionVersion: typeof AUTHORED_ARGUMENT_PROJECTION_VERSION;
} {
  return { params, projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION };
}

/** Native ESM serverModules fields. `source` is already a module, not an IIFE. */
export function nativeModuleFields(
  source: string,
  exports: readonly string[],
  modulePath = "module.js",
  entities: readonly EntityStatement[] = [],
  extraModules: Readonly<Record<string, string>> = {},
): {
  readonly residue: readonly [];
  readonly serverModules: Readonly<Record<string, string>>;
  readonly serverPackages: readonly string[];
  readonly serverPackageIdentity?: string;
  readonly serverTableEntities: Readonly<Record<string, string>>;
  readonly serverCollectionFacts: ReturnType<typeof projectShape>["collectionFacts"];
} {
  void exports;
  const projection = projectShape(entities);
  return {
    residue: [],
    serverModules: {
      [modulePath]: source,
      ...extraModules,
      "__karst/db-schema.js": protectedSchemaModule(projection),
    },
    serverPackages: projection.collectionFacts.nativeExports.length === 0 ? [] : ["drizzle-orm"],
    ...(projection.collectionFacts.nativeExports.length === 0 ? {} : { serverPackageIdentity: "test-dependency-state" }),
    serverTableEntities: Object.fromEntries(
      entities.map((entity) => {
        const mapped = entityProjectionView(entity);
        return [`${mapped.schema}.${mapped.table}`, entity.name] as const;
      }),
    ),
    serverCollectionFacts: projection.collectionFacts,
  };
}
