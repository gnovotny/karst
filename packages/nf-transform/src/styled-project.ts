import {
  harvestClassCandidates,
  type CandidateHarvest,
  type CandidateProvenance,
} from "./class-candidate-harvest";
import {
  normalizeProjectModules,
  type NormalizeProjectOptions,
  type NormProject,
  type ProjectSource,
} from "./project";
import { styledProjectIdOf } from "./styled-project-hash";
import type { NormStylesheetFile, ProjectStylesheetSource } from "./stylesheet";
import type { StyledProjectId } from "@karst/atlas";

/** Raw TSX modules plus the unnormalized stylesheet, before the engine normalizes it. */
export interface ProjectInput {
  readonly modules: ProjectSource;
  readonly stylesheet: ProjectStylesheetSource;
}

/** Engine-normalized stylesheet plus the raw TSX modules to normalize. */
export interface NormalizedProjectInput {
  readonly modules: ProjectSource;
  readonly stylesheet: NormStylesheetFile;
}

export interface NormalizeStyledProjectOptions
  extends NormalizeProjectOptions, CandidateProvenance {}

/**
 * The project model. Carries no `classDegrades`: those priced the legacy
 * class-string canonicalization, which the pinned-Tailwind authority replaces
 * with the stylesheet plus `candidateHarvest`.
 */
export interface StyledNormProject extends Omit<NormProject, "classDegrades"> {
  readonly stylesheet: NormStylesheetFile;
  readonly projectId: StyledProjectId;
  readonly candidateHarvest: CandidateHarvest;
}

/**
 * Graph's sole public project-normalization contract: modules plus an
 * already-normalized stylesheet in, an identified `StyledNormProject` out.
 * Authored class strings are never rewritten. The stylesheet is normalized by
 * the style engine before it arrives — the project service's `createProjectStyleCompiler`
 * owns that step — and graph consumes its opaque id but never re-derives it.
 */
export async function normalizeProject(
  input: NormalizedProjectInput,
  options: NormalizeStyledProjectOptions,
): Promise<StyledNormProject> {
  const { classDegrades: _unpricedUnderPinnedTailwind, ...modules } = await normalizeProjectModules(
    input.modules,
    options,
  );
  const projectId = await styledProjectIdOf({
    files: modules.files,
    stylesheet: input.stylesheet,
  });
  const candidateHarvest = harvestClassCandidates(modules.files, options);
  return {
    ...modules,
    stylesheet: input.stylesheet,
    projectId,
    candidateHarvest,
  };
}
