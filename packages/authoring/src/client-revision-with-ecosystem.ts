import {
  compileRevisionImage as compileCoreRevisionImage,
  type CompileRevisionInput,
} from "./client-revision-core.js";

/** Full service client revision composition. */
export function compileRevisionImage(input: CompileRevisionInput) {
  return compileCoreRevisionImage({
    ...input,
  });
}
