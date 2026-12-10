import type { TransportValueContract } from "./contracts";
import { validateTransportValue } from "./transport-value";

export interface ResultValueIssue {
  readonly path: readonly (string | number)[];
  readonly expected: string;
}

export type ResultValueValidation =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly issues: readonly ResultValueIssue[] };

function expected(contract: TransportValueContract): string {
  switch (contract.kind) {
    case "date":
      return "Date";
    case "literal":
      return JSON.stringify(contract.value);
    case "array":
      return `(${expected(contract.element)})[]`;
    case "tuple":
      return `[${contract.elements.map(expected).join(", ")}]`;
    case "union":
      return contract.variants.map(expected).join(" | ");
    case "form-data":
      return "FormData";
    case "url-search-params":
      return "URLSearchParams";
    default:
      return contract.kind;
  }
}

function variants(contract: TransportValueContract): readonly TransportValueContract[] {
  return contract.kind === "union" ? contract.variants.flatMap(variants) : [contract];
}

/** Project the validator's string path using the container contracts at each step. */
export function resultValueIssue(
  value: unknown,
  contract: TransportValueContract,
  segments: readonly string[],
): ResultValueIssue {
  const path: (string | number)[] = [];
  let candidates: readonly TransportValueContract[] = [contract];
  let current = value;
  for (const segment of segments) {
    const owners = candidates.flatMap(variants);
    // A union can name both arrays and objects. Their actual container shape
    // selects how to present an already diagnosed path; it validates no values.
    const containers = owners.filter((owner) =>
      Array.isArray(current)
        ? owner.kind === "array" || owner.kind === "tuple"
        : owner.kind === "object",
    );
    const index = Number(segment);
    const arrayIndex =
      containers.length > 0 &&
      containers.every((owner) => owner.kind === "array" || owner.kind === "tuple") &&
      Number.isSafeInteger(index) &&
      index >= 0 &&
      String(index) === segment;
    path.push(arrayIndex ? index : segment);
    const children: TransportValueContract[] = [];
    for (const owner of containers) {
      if (owner.kind === "array" && arrayIndex) children.push(owner.element);
      else if (owner.kind === "tuple" && arrayIndex) {
        const element = owner.elements[index];
        if (element !== undefined) children.push(element);
      } else if (owner.kind === "object" && Object.hasOwn(owner.fields, segment)) {
        children.push(owner.fields[segment]!);
      }
    }
    candidates = children;
    // Never execute a getter while projecting a structural refusal.
    try {
      current =
        typeof current === "object" && current !== null
          ? Object.getOwnPropertyDescriptor(current, segment)?.value
          : undefined;
    } catch {
      current = undefined;
    }
  }
  return {
    path,
    expected:
      candidates.length === 0 ? "no additional field" : candidates.map(expected).join(" | "),
  };
}

/** The existing transport validator owns acceptance and detached snapshots. */
export function validateResultValue(
  value: unknown,
  contract: TransportValueContract,
): ResultValueValidation {
  const result = validateTransportValue(value, contract);
  return result.ok
    ? result
    : { ok: false, issues: [resultValueIssue(value, contract, result.failure.path ?? [])] };
}
