/** Canonical absolute NF occurrence path: `root(.index)*`. */
const CANONICAL_OCCURRENCE_PATH = /^root(?:\.(?:0|[1-9][0-9]*))*$/;

/** Decode canonical decimal child indexes without accepting numeric aliases. */
export function occurrenceIndices(value: string): readonly number[] | null {
  if (!CANONICAL_OCCURRENCE_PATH.test(value)) return null;
  if (value === "root") return Object.freeze([]);
  const indices: number[] = [];
  for (const segment of value.slice("root.".length).split(".")) {
    const index = Number(segment);
    if (!Number.isSafeInteger(index) || index < 0 || String(index) !== segment) return null;
    indices.push(index);
  }
  return Object.freeze(indices);
}
