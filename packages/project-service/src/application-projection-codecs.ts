/**
 * The bodies of Helm's element and catalog reads, owned before the port answers them: an element
 * address and a catalog query (KST_SOURCE_REQUEST_INVALID `request-shape` otherwise).
 */
import {
  AuthoredSiteRosterError,
  parseAuthoredSiteHandle,
  validateAuthoredSiteAddress,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import {
  ownSourceTargetBlueprintParamsV1,
  ownSourceTargetTemplateFillsV1,
  ownSourceTargetTemplateRefV1,
} from "@karst/authoring-surface/source-target-contract";
import type { ApplicationCatalogQueryV1 } from "@karst/helm/projection-protocol";

/** The longest instance or assembly id a catalog read takes, in UTF-16 code units. */
const CATALOG_ID_MAX_LENGTH = 128;

/** A KST_SOURCE_REQUEST_INVALID `request-shape` refusal of a Helm projection read, naming the field if one. */
export function shapeError(message: string, field?: string, expected?: string): Error {
  return Object.assign(new Error(message), {
    code: "KST_SOURCE_REQUEST_INVALID",
    fault: "user" as const,
    repair: {
      id: "fix-source-request",
      params: {
        component: "helm-projection",
        reason: "request-shape",
        ...(field === undefined ? {} : { field }),
        ...(expected === undefined ? {} : { expected }),
      },
    },
  });
}

/** Owns an element read's address: its handle spelling or its object form (KST_SOURCE_REQUEST_INVALID otherwise). */
export function ownApplicationElementAddressV1(value: unknown): AuthoredSiteAddress {
  try {
    return typeof value === "string"
      ? parseAuthoredSiteHandle(value)
      : validateAuthoredSiteAddress(value);
  } catch (error) {
    if (!(error instanceof AuthoredSiteRosterError)) throw error;
    throw shapeError(
      `address must be an element address a projection read listed: ${error.message}`,
      "address",
      "an element address",
    );
  }
}

const QUERY_KINDS = [
  "list",
  "read",
  "read-blueprint",
  "read-recipe",
  "instance",
  "assembly",
] as const;
const QUERY_FIELDS: Readonly<Record<(typeof QUERY_KINDS)[number], readonly string[]>> =
  Object.freeze({
    list: [],
    read: ["template", "fills"],
    "read-blueprint": ["blueprint", "params"],
    "read-recipe": ["recipe", "params"],
    instance: ["id"],
    assembly: ["id"],
  });

/**
 * Owns a catalog query as `application_write` owns its entries' arguments: its kind, exact fields, the
 * template reference, fills and parameters (KST_SOURCE_REQUEST_INVALID at `query.<field>` otherwise).
 */
export function ownApplicationCatalogQueryV1(
  query: Readonly<Record<string, unknown>>,
): ApplicationCatalogQueryV1 {
  const kind = query.kind as (typeof QUERY_KINDS)[number];
  if (!QUERY_KINDS.includes(kind))
    throw shapeError(
      `query.kind must be ${QUERY_KINDS.join(", ")}`,
      "query.kind",
      QUERY_KINDS.join(" | "),
    );
  const extra = Object.keys(query).find(
    (field) => field !== "kind" && !QUERY_FIELDS[kind].includes(field),
  );
  if (extra !== undefined)
    throw shapeError(
      `A ${kind} query takes ${["kind", ...QUERY_FIELDS[kind]].join(", ")}, not ${extra}`,
      `query.${extra}`,
    );
  const owned = <T>(field: string, own: () => T): T => {
    try {
      return own();
    } catch (error) {
      if (error instanceof TypeError) throw shapeError(error.message, `query.${field}`);
      throw error;
    }
  };
  const name = (field: string): string => {
    const value = query[field];
    if (typeof value !== "string" || value.length === 0)
      throw shapeError(`query.${field} must be a non-empty string`, `query.${field}`);
    return value;
  };
  switch (kind) {
    case "list":
      return Object.freeze({ kind });
    case "read": {
      const template = owned("template", () =>
        ownSourceTargetTemplateRefV1(query.template, "query.template"),
      );
      return Object.freeze({
        kind,
        template,
        ...(query.fills === undefined
          ? {}
          : {
              fills: owned("fills", () =>
                ownSourceTargetTemplateFillsV1(query.fills, "query.fills"),
              ),
            }),
      });
    }
    case "read-blueprint":
    case "read-recipe": {
      const field = kind === "read-blueprint" ? "blueprint" : "recipe";
      const named = name(field);
      const params =
        query.params === undefined
          ? undefined
          : owned("params", () => ownSourceTargetBlueprintParamsV1(query.params, "query.params"));
      return Object.freeze(
        kind === "read-blueprint"
          ? { kind, blueprint: named, ...(params === undefined ? {} : { params }) }
          : { kind, recipe: named, ...(params === undefined ? {} : { params }) },
      );
    }
    case "instance":
    case "assembly": {
      const id = name("id");
      if (id.length > CATALOG_ID_MAX_LENGTH)
        throw shapeError(
          `query.id is longer than ${String(CATALOG_ID_MAX_LENGTH)} characters`,
          "query.id",
        );
      return Object.freeze({ kind, id });
    }
  }
}
