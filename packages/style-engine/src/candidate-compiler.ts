/** Pinned-Tailwind structural markers (`group`, `peer` and their named forms). */
export const TAILWIND_STRUCTURAL_MARKER_BASES = Object.freeze(["group", "peer"] as const);

const STRUCTURAL_MARKER_NAME = /^[A-Za-z0-9_.%-]+$/;

export function isPinnedTailwindStructuralMarker(candidate: string): boolean {
  const slash = candidate.indexOf("/");
  const base = slash === -1 ? candidate : candidate.slice(0, slash);
  if (!(TAILWIND_STRUCTURAL_MARKER_BASES as readonly string[]).includes(base)) return false;
  return slash === -1 || STRUCTURAL_MARKER_NAME.test(candidate.slice(slash + 1));
}
