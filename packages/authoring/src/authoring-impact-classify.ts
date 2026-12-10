import type { CatalogRoster } from "./project-derive";
import type { DerivedProject } from "./project-derive";
import type { AuthoredRef } from "./project-authoring-contracts";

export type ObservedTargetResolution =
  | { readonly kind: "module" }
  /** The export a project import row names: `binding.imported` of the module its specifier resolves to. */
  | {
      readonly kind: "import";
      readonly binding: DerivedProject["files"][number]["imports"][number];
    }
  | { readonly kind: "component-or-module"; readonly component: string }
  | { readonly kind: "effect-subject" }
  | { readonly kind: "data-effect-subject" }
  | { readonly kind: "unresolved" };

export type ObservedTargetVerdict =
  | { readonly kind: "resolved"; readonly ref: AuthoredRef }
  | { readonly kind: "non-authored"; readonly name: string }
  | { readonly kind: "unknown" };

/**
 * Classify one observed target without discovering either authored or contract authority.
 * Resolution remains the caller's job; this predicate only interprets its answer.
 */
export function classifyObservedTarget(
  project: Pick<DerivedProject, "files">,
  catalog: CatalogRoster,
  file: DerivedProject["files"][number],
  observedName: string,
  resolution: ObservedTargetResolution,
  resolveRef: (name: string) => AuthoredRef | undefined,
): ObservedTargetVerdict {
  // These values deliberately remain explicit inputs even though the injected resolver
  // owns the current resolution algorithm. They prevent this seam from discovering a
  // project or file later when that algorithm grows.
  void project;
  void file;

  const classifiedName =
    resolution.kind === "effect-subject" && observedName.startsWith("module:")
      ? observedName.slice("module:".length)
      : observedName;
  const dot = classifiedName.indexOf(".");
  const base = dot > 0 ? classifiedName.slice(0, dot) : undefined;

  // Authored resolution wins before either non-authored proof. An effect-subject
  // resolver may resolve `Input.focus` to its authored base `Input`; when that base
  // also collides with a contract component, it is a frontier rather than proof that
  // the observed method is authored or non-authored.
  const ref = resolveRef(observedName);
  if (ref !== undefined) {
    if (base !== undefined && catalog.has(base) && resolveRef(base) !== undefined) {
      return { kind: "unknown" };
    }
    return { kind: "resolved", ref };
  }

  // The injected roster is positive authority that an exact component name belongs
  // to the selected catalog rather than the authored project. Authored resolution
  // above still wins, so a project declaration that shadows a catalog name remains
  // authored and an unrecognized name remains an honest frontier.
  if (catalog.has(classifiedName)) {
    return { kind: "non-authored", name: classifiedName };
  }

  if (base !== undefined && resolveRef(base) !== undefined) return { kind: "unknown" };

  return { kind: "unknown" };
}
