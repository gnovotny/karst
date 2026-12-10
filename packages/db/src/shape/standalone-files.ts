import { emitCollectionDts } from "@karst/nf-transform/dts";
import type { EntityStatement } from "@karst/nf-core";

import type { StandaloneSchemaFiles } from "../collection-collector";
import {
  emitCollectionSchemaModule,
  emitSqliteCollectionSchemaModule,
  type RequiredColumns,
} from "./collection-schema-source";
import { projectShape, type ShapeProjection } from "./projection";

const REGISTRY_HEADER =
  "/** Generated from the collection declarations in src/ by db:schema. Commit this file; do not edit it. */\n";

/**
 * The shape of an exported app, in collection name order. `db/schema.ts` numbers its tables by
 * position, and the eject reads modules in path order while `db:schema` reads them in evaluation
 * order; the name order gives both the same bytes.
 */
export function standaloneSchemaProjection(
  statements: readonly EntityStatement[],
): ShapeProjection {
  return projectShape(
    [...statements].sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    ),
  );
}

function karstEnvDts(projection: ShapeProjection): string {
  return emitCollectionDts(projection.collectionFacts, {
    topicNames: ["storage"],
  }).replace(/^\/\*\*[^\n]*\*\/\n/u, REGISTRY_HEADER);
}

/** The eject and `db:schema` both write these bytes. */
export function standaloneSchemaFiles(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): StandaloneSchemaFiles {
  return {
    "db/schema.ts": emitCollectionSchemaModule(projection, {
      profile: "standalone",
      requiredColumns,
    }),
    "karst-env.d.ts": karstEnvDts(projection),
  };
}

/** The same files for an exported SQLite app: a `drizzle-orm/sqlite-core` schema module. */
export function standaloneSqliteSchemaFiles(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): StandaloneSchemaFiles {
  return {
    "db/schema.ts": emitSqliteCollectionSchemaModule(projection, requiredColumns),
    "karst-env.d.ts": karstEnvDts(projection),
  };
}
