import {
  analysisImportAuthoritiesOf,
  analyzeModule,
  foreignImportsOf,
  isAnalysisBudgetRefusal,
  liftedHandlerNodesOf,
  OPEN_TIER_GRANTS,
  positionProjectEffectsRejectionV1,
  type CompleteColdFactsV1,
  type ModuleEffects,
} from "@karst/authoring/project-session";
import { admittedCallableOccurrencesOf } from "@karst/authoring/project-session";

/**
 * Package-private effects projection used by preview impact. A module whose analysis exceeds a
 * budget gets no entry: impact reports its declarations as unknown. Preview impact runs after the
 * gate admitted the candidate, over every module of both sides, so refusing there would refuse
 * saves whose analysis never reaches that module.
 */
export function projectAuthoringImpactEffectsV1(
  project: CompleteColdFactsV1["derived"],
): ReadonlyMap<string, ModuleEffects> {
  const knownPaths = new Set(project.files.map((file) => file.path));
  const effectsByPath = new Map<string, ModuleEffects>();
  for (const file of project.files) {
    const authorities = analysisImportAuthoritiesOf(project, file.path, file.imports);
    const liftedHandlerNodes = liftedHandlerNodesOf(file.module);
    const admittedCallableOccurrences = admittedCallableOccurrencesOf(file.path, file.module);
    const foreignImports = foreignImportsOf(file.path, file.imports, knownPaths);
    let effects: ModuleEffects;
    try {
      effects = analyzeModule(file.module.nf, {
        ...(authorities.capabilityImports.length === 0
          ? {}
          : { capabilityImports: authorities.capabilityImports }),
        ...(authorities.tableImports.length === 0
          ? {}
          : { tableImports: authorities.tableImports }),
        ...(authorities.drizzleOperatorImports.length === 0
          ? {}
          : { drizzleOperatorImports: authorities.drizzleOperatorImports }),
        ...(liftedHandlerNodes.size === 0 ? {} : { liftedHandlerNodes }),
        admittedCallableOccurrences: {
          modulePath: file.path,
          facts: admittedCallableOccurrences,
        },
        ...(foreignImports.length === 0 ? {} : { foreignImports, grants: OPEN_TIER_GRANTS }),
        ...(authorities.projectFunctionImports.length === 0
          ? {}
          : { projectFunctionImports: authorities.projectFunctionImports }),
        ...(authorities.importedModuleCells.length === 0
          ? {}
          : { importedModuleCells: authorities.importedModuleCells }),
      });
    } catch (error) {
      if (isAnalysisBudgetRefusal(error)) continue;
      throw positionProjectEffectsRejectionV1(project, error, file.path);
    }
    effectsByPath.set(file.path, effects);
  }
  return effectsByPath;
}
