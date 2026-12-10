import {
  connect as connectDatabase,
  type CommitMode,
} from "../../../../db/src/standalone-postgres";
import type { StandaloneCollectionSchema } from "../../../../db/src/standalone-schema";

export type { StandaloneCollectionSchema } from "../../../../db/src/standalone-schema";
export type { CommitMode } from "../../../../db/src/standalone-postgres";
export {
  commitModeOf,
  declareCommitMode,
  markAuthoredThrow,
  registerAuthoredClass,
  runInRequestScope,
  serverErrorAnswer,
  wrapServerFunctionInvocation,
} from "../../../../db/src/standalone-postgres";

/** The exported project's server bootstrap installs its explicit PostgreSQL binding. */
export function connect(
  input: StandaloneCollectionSchema,
  options?: { readonly connectionString?: string; readonly commit?: CommitMode },
): void {
  connectDatabase(input, options);
}
