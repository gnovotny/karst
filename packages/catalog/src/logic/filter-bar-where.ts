/**
 * The `where` a list's filter bar sends, checked on the server. `filters` crosses from the client:
 * only FilterBar's shape reaches find. {} or { and: [entry, ...] }, each entry one field with
 * { in: string[] }, { includes_any: string[] } (a multiple enum's picks), { equals: boolean },
 * { exists: boolean } (a preset's empty or set relationship), Date bounds under
 * greater_than_equal and less_than, or finite number bounds under greater_than_equal and
 * less_than_equal. The db checks the operator against the field kind. Any other shape throws the
 * coded KST_COLLECTION_OPERATION_INVALID `invalid-filter` error.
 */
export function filterBarWhere(
  filters: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const plain = (value: unknown): boolean =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const entryFits = (entry: unknown): boolean => {
    if (!plain(entry) || Object.keys(entry as object).length !== 1) return false;
    const [name, raw] = Object.entries(entry as Readonly<Record<string, unknown>>)[0]!;
    if (name === "and" || name === "or" || !plain(raw)) return false;
    const operators = raw as Readonly<Record<string, unknown>>;
    const keys = Object.keys(operators).sort().join(",");
    if (keys === "in" || keys === "includes_any") {
      const picks = operators[keys];
      return (
        Array.isArray(picks) && picks.length > 0 && picks.every((item) => typeof item === "string")
      );
    }
    if (keys === "equals") return typeof operators.equals === "boolean";
    if (keys === "exists") return typeof operators.exists === "boolean";
    const bounds = Object.values(operators);
    return (
      (["greater_than_equal", "less_than", "greater_than_equal,less_than"].includes(keys) &&
        bounds.every((bound) => bound instanceof Date)) ||
      (["greater_than_equal", "less_than_equal", "greater_than_equal,less_than_equal"].includes(
        keys,
      ) &&
        bounds.every((bound) => typeof bound === "number" && Number.isFinite(bound)))
    );
  };
  const filterKeys = plain(filters) ? Object.keys(filters) : [""];
  if (
    filterKeys.length > 0 &&
    !(
      filterKeys.length === 1 &&
      filterKeys[0] === "and" &&
      Array.isArray(filters.and) &&
      filters.and.length > 0 &&
      filters.and.every(entryFits)
    )
  ) {
    throw Object.assign(new Error("KST_COLLECTION_OPERATION_INVALID: invalid-filter"), {
      code: "KST_COLLECTION_OPERATION_INVALID",
      fault: "user",
      repair: {
        id: "correct-collection-operation",
        params: { reason: "invalid-filter", operation: "find", path: "filters" },
      },
    });
  }
  return filters;
}
