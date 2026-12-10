/**
 * Structured request-shape refusal for the host executors. KST_SERVER_ARGUMENTS_INVALID already
 * owns request-args shape rejection, so missing authored fields do not need a
 * new registry code. Both server and replay preserve diagnostic-shaped throws
 * as their resolved refusal/abort unions.
 */
class AuthoredArgumentsError extends Error {
  readonly code = "KST_SERVER_ARGUMENTS_INVALID" as const;
  readonly fault = "user" as const;
  readonly repair: {
    readonly id: "fix-args";
    readonly params: { readonly issues: readonly string[] };
  };

  constructor(
    readonly missing: readonly string[],
    detail = `request object is missing required authored argument field(s): ${missing.join(", ")}`,
  ) {
    super(`KST_SERVER_ARGUMENTS_INVALID: ${detail}`);
    this.name = "AuthoredArgumentsError";
    this.repair = { id: "fix-args", params: { issues: [detail] } };
  }
}

/** The projection-descriptor spelling of a rest parameter: its name after `...`. */
export const REST_PARAMETER_PREFIX = "...";

/**
 * Project one host request payload onto a committed function's authored
 * parameter list. The wire carries one object, while the language function may
 * author zero, one, or several parameters: zero receives nothing, one receives
 * the whole payload, and several receive the like-named fields. A final rest
 * parameter (`...name` in `params`) always projects by field: its field, when
 * present, is an array spread as the trailing arguments, and an absent field
 * supplies none. `admitRest` validates the spread elements and returns the
 * admitted values, or `null` to refuse them. There is no capability parameter
 * convention here; a parameter named `ctx` is ordinary and shadows the
 * invocation endowment like every other authored parameter.
 */
export function projectAuthoredArguments(
  params: readonly string[],
  payload: unknown,
  admitRest: (values: readonly unknown[]) => readonly unknown[] | null = (values) => values,
): readonly unknown[] {
  const last = params.at(-1);
  const rest = last?.startsWith(REST_PARAMETER_PREFIX)
    ? last.slice(REST_PARAMETER_PREFIX.length)
    : undefined;
  const named = rest === undefined ? params : params.slice(0, -1);
  if (rest === undefined && params.length === 0) return [];
  if (rest === undefined && params.length === 1) return [payload];

  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const fields = payload as Record<string, unknown>;
    const missing = named.filter((name) => !Object.prototype.hasOwnProperty.call(fields, name));
    if (missing.length > 0) throw new AuthoredArgumentsError(missing);
    const values = named.map((name) => fields[name]);
    if (rest === undefined || !Object.prototype.hasOwnProperty.call(fields, rest)) return values;
    const spread = fields[rest];
    if (!Array.isArray(spread)) {
      throw new AuthoredArgumentsError(
        [rest],
        `rest argument field ${JSON.stringify(rest)} must be an array`,
      );
    }
    const admitted = admitRest(spread);
    if (admitted === null) {
      throw new AuthoredArgumentsError(
        [rest],
        `rest argument field ${JSON.stringify(rest)} holds a value outside the server transport`,
      );
    }
    return [...values, ...admitted];
  }

  // Several authored parameters can only be projected from a named-field
  // record. Treat arrays, null, and scalars as missing every authored field;
  // never bind the whole payload to param 0 and synthesize undefined for the
  // rest (that silently changes the handler's call contract).
  throw new AuthoredArgumentsError(rest === undefined ? params : [...named, rest]);
}
