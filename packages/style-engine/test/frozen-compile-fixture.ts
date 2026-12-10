/**
 * The frozen-graph compile: resolve the frozen
 * CSS graph (every config/plugin/import refusal happens here, before Tailwind loads anything), then
 * build with the frozen compiler over the resolved closure only.
 */
import type { CandidateDiscoveryMode } from "@karst/nf-transform";

import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { createFrozenStyleCompiler } from "../src/frozen-style-compiler";
import {
  resolveCssGraph,
  type ResolvedCssClosure,
  type ResolverInput,
  type ResolverResult,
} from "../src/resolver";

export interface FrozenCompileInput extends ResolverInput {
  readonly candidateDiscovery: CandidateDiscoveryMode;
  readonly candidates?: readonly string[];
}

export async function compileFrozenForTest(
  input: FrozenCompileInput,
): Promise<ResolverResult<{ readonly css: string; readonly closure: ResolvedCssClosure }>> {
  const resolved = resolveCssGraph({
    sources: input.sources,
    bytes: input.bytes,
    edges: input.edges,
    candidateDiscovery: input.candidateDiscovery,
  });
  if (!resolved.ok) return resolved;
  const compiler = await createFrozenStyleCompiler(
    resolved.value,
    {},
    false,
    "prebuilt",
    CATALOG_CANDIDATE_STYLE_CONTRACT,
  );
  return {
    ok: true,
    value: Object.freeze({
      css: compiler.build([...(input.candidates ?? [])]),
      closure: resolved.value,
    }),
  };
}
