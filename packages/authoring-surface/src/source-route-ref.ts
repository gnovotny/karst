import { isCanonicalProjectModulePath } from "@karst/nf-core";
import type { SourceRouteRefV1 } from "./source-facts.js";
/** Source-bound route addresses distinguish occurrences sharing a layout component. */
export const SOURCE_ROUTE_REF_SCHEMA_V1 = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["kind", "path", "fullPath", "sourceHash", "occurrence"],
  properties: Object.freeze({
    kind: { const: "route" },
    path: { type: "string", minLength: 1, maxLength: 512 },
    fullPath: { type: "string", minLength: 1, maxLength: 512 },
    sourceHash: { type: "string", pattern: "^b3:[0-9a-f]{32}$" },
    occurrence: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } },
  }),
});

/** Decode a copied address. Membership is checked against the accepted facts by its consumer. */
export function ownSourceRouteRefV1(value: unknown, at = "route address"): SourceRouteRefV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be a route address`);
  const row = value as Record<string, unknown>;
  const fields = ["kind", "path", "fullPath", "sourceHash", "occurrence"];
  if (
    Object.keys(row).some((key) => !fields.includes(key)) ||
    fields.some((key) => !Object.hasOwn(row, key)) ||
    row.kind !== "route" ||
    typeof row.path !== "string" ||
    !isCanonicalProjectModulePath(row.path) ||
    typeof row.fullPath !== "string" ||
    !row.fullPath.startsWith("/") ||
    typeof row.sourceHash !== "string" ||
    !/^b3:[0-9a-f]{32}$/u.test(row.sourceHash) ||
    !Array.isArray(row.occurrence) ||
    row.occurrence.length === 0 ||
    row.occurrence.some((index) => !Number.isSafeInteger(index) || index < 0)
  )
    throw new TypeError(`${at} must be a copied route address`);
  return Object.freeze({
    kind: "route",
    path: row.path,
    fullPath: row.fullPath,
    sourceHash: row.sourceHash as `b3:${string}`,
    occurrence: Object.freeze([...row.occurrence]),
  });
}
