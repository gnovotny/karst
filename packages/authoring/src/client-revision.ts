/**
 * Historical service client-revision composer. Existing direct imports retain
 * the checkout-resolving ecosystem authority; narrow project composition uses
 * `client-revision-core.ts` instead.
 */
export * from "./client-revision-core.js";

import { type CompileRevisionInput } from "./client-revision-core.js";
import { compileRevisionImage as compileFullRevisionImage } from "./client-revision-with-ecosystem.js";

export function compileRevisionImage(input: CompileRevisionInput) {
  return compileFullRevisionImage(input);
}
