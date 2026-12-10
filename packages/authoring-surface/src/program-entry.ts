/** The entry module a program without a saved head starts from, and where fills go in it. */
import type { SourceTargetTemplatePlacementV1 } from "./source-target-contract.js";
import { ownProgramId, type ProgramId, type ProgramSourceFile } from "./program-id.js";

/**
 * The entry module a program without a saved head is filled into: `Main`, default-exported
 * from `karst-programs/<id>/main.tsx`, renders an empty `<main>`. Place fills into it as JSX
 * under the component (`component`) to render them.
 */
export function programEntryV1(
  programId: ProgramId,
): ProgramSourceFile & { readonly component: "Main" } {
  return Object.freeze({
    path: `karst-programs/${programId}/main.tsx`,
    component: "Main" as const,
    source: "export default function Main() {\n  return <main></main>;\n}\n",
  });
}

/**
 * Where `catalog-instance-create-set` renders fills into a program without a saved head:
 * last inside `Main`, the synthesized entry's default-exported component (`programEntryV1`).
 */
export function programEntryPlacementV1(programId: string): SourceTargetTemplatePlacementV1 {
  const entry = programEntryV1(ownProgramId(programId));
  return Object.freeze({
    kind: "jsx",
    parent: Object.freeze({ kind: "component", path: entry.path, name: entry.component }),
    placement: Object.freeze({ kind: "last" }),
  }) as SourceTargetTemplatePlacementV1;
}
