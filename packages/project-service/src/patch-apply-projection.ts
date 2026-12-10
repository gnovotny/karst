/**
 * A `CanonicalAssessmentDiagnosticV1` is `{code,fault,repairId,params:[{key,value}]}`
 * — the gate's exact encodable form, which carries no message and no `repair`
 * object. Public projections need both, so give every canonical row the same
 * label before it reaches the registered-diagnostic serving check.
 */
export function publicAssessmentDiagnosticRowV1(value: unknown): unknown {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    "repair" in value ||
    "message" in value ||
    !("repairId" in value) ||
    typeof value.repairId !== "string" ||
    !("params" in value) ||
    !Array.isArray(value.params)
  ) {
    return value;
  }
  const row = value as {
    readonly code?: unknown;
    readonly fault?: unknown;
    readonly repairId: string;
    readonly params: readonly unknown[];
  };
  return Object.freeze({
    code: row.code,
    fault: row.fault,
    message: `authoring assessment ${String(row.code)}`,
    repair: Object.freeze({
      id: row.repairId,
      params: Object.freeze(
        Object.fromEntries(
          row.params.map((item) => {
            if (
              item === null ||
              typeof item !== "object" ||
              Array.isArray(item) ||
              typeof Reflect.get(item, "key") !== "string" ||
              typeof Reflect.get(item, "value") !== "string"
            ) {
              throw new TypeError("authoring assessment diagnostic params are invalid");
            }
            return [Reflect.get(item, "key") as string, Reflect.get(item, "value") as string];
          }),
        ),
      ),
    }),
  });
}
