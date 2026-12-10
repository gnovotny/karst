import {
  collectionStatementFromDescriptorsV1,
  type CollectionStatementRefusalV1,
} from "@karst/nf-core";

import type { CollectedCollectionDeclaration, StandaloneSchemaFiles } from "./collection-collector";
import type { RequiredColumns } from "./shape/collection-schema-source";
import {
  standaloneSchemaFiles,
  standaloneSchemaProjection,
  standaloneSqliteSchemaFiles,
} from "./shape/standalone-files";

export {
  collectCollectionDeclarations,
  type CollectedCollectionDeclaration,
  type StandaloneSchemaFiles,
} from "./collection-collector";

function declarationRefused(refusal: CollectionStatementRefusalV1): Error {
  return Object.assign(new Error(`${refusal.code}: ${refusal.message}`), {
    code: refusal.code,
    fault: "user" as const,
    repair: refusal.repair,
  });
}

/**
 * The generated files of an exported app, from the values `collection()` returned: the same
 * decoder and emitters as the eject, for the app's database engine. Throws a coded error on a
 * declaration Karst would refuse, before anything is returned to write.
 */
export function emitStandaloneSchemaFiles(
  declarations: readonly CollectedCollectionDeclaration[],
  engine: "postgres" | "sqlite" = "postgres",
  requiredColumns: RequiredColumns = "not-null",
): StandaloneSchemaFiles {
  const statements = declarations.map(({ name, fields, title, access }) => {
    const decoded = collectionStatementFromDescriptorsV1(name, fields, title, access);
    if (!decoded.ok) throw declarationRefused(decoded.refusal);
    return decoded.statement;
  });
  const projection = standaloneSchemaProjection(statements);
  return engine === "sqlite"
    ? standaloneSqliteSchemaFiles(projection, requiredColumns)
    : standaloneSchemaFiles(projection, requiredColumns);
}
