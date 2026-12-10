/**
 * The exported project's `db:schema` regenerates `db/schema.ts` and `karst-env.d.ts` from its
 * `collection()` calls.
 */
export {
  collectCollectionDeclarations,
  emitStandaloneSchemaFiles,
} from "../../../../db/src/schema-emit";
export type {
  CollectedCollectionDeclaration,
  StandaloneSchemaFiles,
} from "../../../../db/src/schema-emit";
