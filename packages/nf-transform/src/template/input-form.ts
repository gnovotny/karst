import type { TransportValueContract } from "@karst/server-operation";
import { resolveResultType, type ResultTypeResolutionOptions } from "../inline-result-type";

type InputFormNodeV1 = {
  readonly kind:
    | "object"
    | "array"
    | "text"
    | "number"
    | "boolean"
    | "date"
    | "choice"
    | "multi-choice"
    | "constant";
  readonly parent: number;
  readonly name: string;
  readonly required: boolean;
  readonly nullable?: boolean;
  readonly multiline?: boolean;
  readonly withTime?: boolean;
  readonly options: readonly string[];
  readonly optionKinds: readonly string[];
};
export type InputFormDefinitionV1 = {
  readonly wrapped: boolean;
  readonly nodes: readonly InputFormNodeV1[];
};
export interface InputFormOptionsV1 extends ResultTypeResolutionOptions {
  readonly multiline?: readonly string[];
  readonly dateTime?: readonly string[];
}
export interface InputFormPathRefusalV1 {
  readonly ok: false;
  readonly code: "KST_FORM_FIELD_PATH_INCOMPATIBLE";
  readonly reason: string;
  readonly repair: {
    readonly id: "use-supported-form-field-path";
    readonly params: {
      readonly hole: "multiline" | "dateTime";
      readonly path: string;
      readonly expected: "string" | "Date";
    };
  };
}
export interface InputFormContractRefusalV1 {
  readonly ok: false;
  readonly code: "KST_RESULT_TYPE_UNSUPPORTED" | "KST_FORM_FIELD_UNSUPPORTED";
  readonly reason: string;
  readonly repair: {
    readonly id: "use-inline-result-type" | "use-supported-form-field";
    readonly params: { readonly reason: string };
  };
}

/** Map an admitted transport contract once; runtime consumes this plain descriptor. */
export function inputFormDefinitionV1(
  source: string,
  options: InputFormOptionsV1 = {},
):
  | { readonly ok: true; readonly definition: InputFormDefinitionV1 }
  | InputFormContractRefusalV1
  | InputFormPathRefusalV1 {
  const lowered = resolveResultType(source, options);
  if (!lowered.ok) return lowered;
  const nodes: InputFormNodeV1[] = [];
  let refused: string | undefined;
  function append(
    contract: TransportValueContract,
    parent: number,
    name: string,
    required: boolean,
  ): void {
    let nullable = false;
    if (contract.kind === "union") {
      const nonNull = contract.variants.filter((variant) => variant.kind !== "null");
      if (
        nonNull.length === 1 &&
        nonNull.length < contract.variants.length &&
        ["string", "number", "date"].includes(nonNull[0]!.kind)
      ) {
        nullable = true;
        contract = nonNull[0]!;
      }
    }
    let kind: InputFormNodeV1["kind"];
    let values: readonly (null | boolean | number | string)[] = [];
    switch (contract.kind) {
      case "object":
        kind = "object";
        break;
      case "array":
        if (
          contract.element.kind === "union" &&
          contract.element.variants.every(
            (variant) => variant.kind === "literal" || variant.kind === "null",
          )
        ) {
          kind = "multi-choice";
          values = contract.element.variants.map((variant) =>
            variant.kind === "literal" ? variant.value : null,
          );
        } else kind = "array";
        break;
      case "string":
        kind = "text";
        break;
      case "number":
        kind = "number";
        break;
      case "boolean":
        kind = "boolean";
        break;
      case "date":
        kind = "date";
        break;
      case "null":
        kind = "constant";
        values = [null];
        break;
      case "literal":
        kind = "constant";
        values = [contract.value];
        break;
      case "union":
        if (
          !contract.variants.every(
            (variant) => variant.kind === "literal" || variant.kind === "null",
          )
        ) {
          refused = "non-literal-union";
          return;
        }
        kind = "choice";
        values = contract.variants.map((variant) =>
          variant.kind === "literal" ? variant.value : null,
        );
        break;
      default:
        refused = `unsupported-field-${contract.kind}`;
        return;
    }
    const index = nodes.length;
    nodes.push(
      Object.freeze({
        kind,
        parent,
        name,
        required,
        ...(nullable ? { nullable: true } : {}),
        options: Object.freeze(values.map(String)),
        optionKinds: Object.freeze(values.map((value) => (value === null ? "null" : typeof value))),
      }),
    );
    if (contract.kind === "object") {
      for (const [field, value] of Object.entries(contract.fields)) {
        append(value, index, field, !contract.optional?.includes(field));
      }
    } else if (contract.kind === "array" && kind === "array")
      append(contract.element, index, "", true);
  }
  const wrapped = lowered.contract.kind !== "object";
  append(
    wrapped ? { kind: "object", fields: { value: lowered.contract } } : lowered.contract,
    -1,
    "",
    true,
  );
  if (refused !== undefined)
    return {
      ok: false,
      code: "KST_FORM_FIELD_UNSUPPORTED",
      reason: refused,
      repair: { id: "use-supported-form-field", params: { reason: refused } },
    };
  const pathAt = (index: number): string => {
    const path: string[] = [];
    let current = index;
    while (current > 0) {
      const node = nodes[current]!;
      if (!(wrapped && node.parent === 0)) path.unshift(node.name);
      current = node.parent;
    }
    return path.join(".");
  };
  for (const hole of ["multiline", "dateTime"] as const) {
    for (const path of options[hole] ?? []) {
      const index = nodes.findIndex(
        (node, index) =>
          index > 0 &&
          pathAt(index) === path &&
          node.kind === (hole === "multiline" ? "text" : "date"),
      );
      if (index < 0)
        return {
          ok: false,
          code: "KST_FORM_FIELD_PATH_INCOMPATIBLE",
          reason: "invalid-form-field-path",
          repair: {
            id: "use-supported-form-field-path",
            params: { hole, path, expected: hole === "multiline" ? "string" : "Date" },
          },
        };
      nodes[index] = Object.freeze({
        ...nodes[index]!,
        [hole === "multiline" ? "multiline" : "withTime"]: true,
      });
    }
  }
  return { ok: true, definition: Object.freeze({ wrapped, nodes: Object.freeze(nodes) }) };
}
