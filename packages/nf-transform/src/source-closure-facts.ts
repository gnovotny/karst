import type {
  ClosureAnalysisProjectFacts,
  RetainedSourceReferenceDisposition,
  RetainedSourceReferenceFact,
} from "@karst/nf-core";

/**
 * Source-only facts for references whose semantic owner follows NF closure
 * traversal. Exact import locals are bindings even before a single-file pass
 * can resolve a relative target. Exported ordinary functions are project-callable roots, so
 * their unresolved names remain facts for the project closure analyzer rather
 * than becoming NF capture errors. The shared analyzer handles pinned browser
 * ambients before consulting this predicate.
 */
export function retainedSourceReferenceDisposition(
  importLocalsByModule: ReadonlyMap<string, ReadonlySet<string>>,
): NonNullable<ClosureAnalysisProjectFacts["retainedSourceReferenceDisposition"]> {
  return (fact: RetainedSourceReferenceFact): RetainedSourceReferenceDisposition | undefined => {
    if (importLocalsByModule.get(fact.modulePath)?.has(fact.reference.name) === true) {
      return "external-import";
    }
    if (fact.ownerKind === "FuncDecl" && fact.ownerExported) {
      return "semantic-owner";
    }
    return undefined;
  };
}
