import { connect as connectDatabase, type CommitMode } from "../../../../db/src/standalone-sqlite";
import type { StandaloneCollectionSchema } from "../../../../db/src/standalone-schema";

export type { StandaloneCollectionSchema } from "../../../../db/src/standalone-schema";
export type { CommitMode } from "../../../../db/src/standalone-sqlite";
export {
  commitModeOf,
  declareCommitMode,
  markAuthoredThrow,
  registerAuthoredClass,
  runInRequestScope,
  serverErrorAnswer,
  wrapServerFunctionInvocation,
} from "../../../../db/src/standalone-sqlite";

/**
 * The SQLite export's server bootstrap binds its file through `node:sqlite`, applying the
 * `migrations` folder at the first data operation.
 */
export function connect(
  input: StandaloneCollectionSchema,
  options: { readonly file: string; readonly migrations?: string; readonly commit?: CommitMode },
): void {
  connectDatabase(input, options);
}
