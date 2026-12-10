/**
 * JSON schemas of the catalog fill shapes and of a removal's result, shared by `template_read`
 * (`source-target-tools.ts`), the results (`source-target-results.schemas.ts`) and the
 * `application_write` entries that take the same inputs. A schema that
 * takes `ref` admits that reference form where `application_write` resolves one.
 */
import { SOURCE_ROUTE_REF_SCHEMA_V1 } from "./source-route-ref.js";
import { fieldText } from "./prompt-fragment.js";

/** A template instance's id (`i:…`) and an assembly's (`a:…`): the owners, the tools and the schemas share these. */
export const CATALOG_INSTANCE_ID_PATTERN_V1 = /^i:[a-z0-9]+$/u;
export const CATALOG_ASSEMBLY_ID_PATTERN_V1 = /^a:[a-z0-9]+$/u;
/**
 * A declaration node id, `decl:<module stem>#<name>`, unanchored: a looser shape check (the stem is
 * not validated here); `parseApplicationDeclarationIdV1` is the exact check.
 */
export const APPLICATION_DECLARATION_ID_PATTERN_V1 = String.raw`decl:[^#]+#[$_\p{ID_Start}][$\u200c\u200d_\p{ID_Continue}]*`;

const closed = (properties: object, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** A placement arm's object schema: closed, every listed field required. */
const placementObject = (properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const NONEMPTY_PATH = { type: "string", minLength: 1 };
const NONEMPTY_NAME = { type: "string", minLength: 1 };
/** `rosterId:modulePath[#declaration]:siteId`, or its short handle, without `rosterId:modulePath` and with the base's `@` tag, beside the request's `base`. */
const ADDRESS_HANDLE = {
  type: "string",
  pattern:
    "^(?:b3:[0-9a-f]{32}:[^#:]+)?(?:#[^.#:]+(?:\\.[^.#:]+)?)?:s(?:0|[1-9][0-9]*)(?:@[0-9a-f]{8})?$",
};
/** A request's `base`, `rosterId:modulePath`, which each short handle it sends joins; the tool descriptions teach it. */
export const HANDLE_BASE_SCHEMA_V1 = Object.freeze({
  type: "string",
  pattern: "^b3:[0-9a-f]{32}:[^#:]+$",
});
const MODULE_REF = placementObject({ kind: { const: "module" }, path: NONEMPTY_PATH });
const COMPONENT_REF = placementObject({
  kind: { const: "component" },
  path: NONEMPTY_PATH,
  name: NONEMPTY_NAME,
});
const MODULE_DECLARATION = placementObject({
  kind: { const: "declaration" },
  scope: { const: "module" },
  path: NONEMPTY_PATH,
  name: NONEMPTY_NAME,
});
const COMPONENT_DECLARATION = placementObject({
  kind: { const: "declaration" },
  scope: { const: "component" },
  path: NONEMPTY_PATH,
  component: NONEMPTY_NAME,
  name: NONEMPTY_NAME,
});
/** Where in an existing module a declaration lands. */
const DECLARATION_PLACEMENT = {
  oneOf: [
    placementObject({ kind: { const: "start" } }),
    placementObject({
      kind: { enum: ["before", "after"] },
      target: { oneOf: [MODULE_DECLARATION, COMPONENT_DECLARATION, COMPONENT_REF, ADDRESS_HANDLE] },
    }),
  ],
};
const DECLARATION_ID = { type: "string", pattern: `^${APPLICATION_DECLARATION_ID_PATTERN_V1}$` };
/** A JSX parent: a component by ComponentRef or declaration id, an element by address, or `ref`. */
const jsxParent = (ref: unknown) => ({
  oneOf: [COMPONENT_REF, DECLARATION_ID, ADDRESS_HANDLE, ref],
  description: fieldText("placement-jsx-parent"),
});
const JSX_PLACEMENT = {
  oneOf: [
    placementObject({ kind: { enum: ["first", "last"] } }),
    placementObject({ kind: { enum: ["before", "after"] }, sibling: { oneOf: [ADDRESS_HANDLE] } }),
  ],
};
const either = (schema: unknown, ref: unknown) =>
  ref === undefined ? schema : { anyOf: [schema, ref] };

/** A catalog template (`Template`): a library template by name, or a project template by its export. */
export const CATALOG_TEMPLATE_REF_SCHEMA_V1 = Object.freeze({
  oneOf: [
    closed({ library: { type: "string", minLength: 1 } }),
    closed({
      project: closed({
        path: { type: "string", minLength: 1 },
        export: { type: "string", minLength: 1 },
      }),
    }),
  ],
  description: fieldText("catalog-template-ref"),
});
export const CATALOG_BLUEPRINT_PARAMS_SCHEMA_V1 = Object.freeze({
  type: "object",
  additionalProperties: {},
  description: fieldText("catalog-params"),
});
const leafFills = [
  closed({
    kind: { const: "literal" },
    value: {},
  }),
  closed(
    {
      kind: { const: "field-path" },
      path: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
      binding: { type: "string", minLength: 1 },
    },
    ["kind", "path"],
  ),
  closed({ kind: { const: "scope-binding" }, name: { type: "string", minLength: 1 } }),
  closed({
    kind: { const: "external-reference" },
    module: { type: "string", minLength: 1 },
    export: { type: "string", minLength: 1 },
  }),
  closed({
    kind: { const: "expression" },
    source: {
      type: "string",
      minLength: 1,
      description: fieldText("catalog-tsx-expression"),
    },
  }),
];
const CHILD_KEY_SCHEMA = {
  type: "string",
  pattern: "^c:[a-z0-9]+$",
  description: fieldText("catalog-key"),
};
const UPDATE_CHILD_KEY_SCHEMA = {
  ...CHILD_KEY_SCHEMA,
  description: fieldText("changes-child-key"),
};

/**
 * One fill of a create (`Fill`), its child templates `template` (a use of `Template`). A child's
 * nested fills are objects here; the owner checks each.
 */
export function catalogFillSchemaV1(template: unknown): object {
  const nestedFills = {
    type: "object",
    additionalProperties: { type: "object" },
    description: fieldText("catalog-nested-fills"),
  };
  return {
    oneOf: [
      ...leafFills,
      closed(
        { kind: { const: "child-template" }, key: CHILD_KEY_SCHEMA, template, fills: nestedFills },
        ["kind", "template", "fills"],
      ),
      closed({
        kind: { const: "child-list" },
        items: {
          type: "array",
          items: closed({ key: CHILD_KEY_SCHEMA, template, fills: nestedFills }, [
            "template",
            "fills",
          ]),
        },
      }),
    ],
  };
}
/** A create's fills by slot id, each `fill` (a use of `Fill`) or, with `ref`, that reference. */
export function catalogFillsSchemaV1(fill: unknown, ref?: unknown): object {
  return {
    type: "object",
    description: fieldText("catalog-fills"),
    additionalProperties: ref === undefined ? fill : { oneOf: [fill, ref] },
  };
}
/**
 * An update's fills: slot changes; a fill may also be `ref`, or `null` to clear the slot. Every child
 * needs its key, which the host checks: its refusal names the recorded keys a child without one means.
 */
export function catalogUpdateFillsSchemaV1(template: unknown, ref: unknown): object {
  const nestedFills = {
    type: "object",
    additionalProperties: { type: ["object", "null"] },
    description: fieldText("changes-nested-keys"),
  };
  return {
    type: "object",
    description: fieldText("changes-fills"),
    additionalProperties: {
      oneOf: [
        ...leafFills,
        closed(
          {
            kind: { const: "child-template" },
            key: UPDATE_CHILD_KEY_SCHEMA,
            template,
            fills: nestedFills,
          },
          ["kind", "template", "fills"],
        ),
        closed(
          {
            kind: { const: "child-list" },
            items: {
              type: "array",
              items: closed({ key: UPDATE_CHILD_KEY_SCHEMA, template, fills: nestedFills }, [
                "template",
                "fills",
              ]),
            },
          },
          ["kind", "items"],
        ),
        ref,
        { type: "null" },
      ],
    },
  };
}
/**
 * An update's `append`: children added to a child-list slot of an existing object, or literal
 * items added to a literal list slot.
 */
export function catalogAppendSchemaV1(template: unknown): object {
  return {
    // One of children and items; the request owner refuses both or neither.
    ...closed(
      {
        template,
        slot: { type: "string", minLength: 1, description: fieldText("changes-append-slot") },
        children: {
          type: "array",
          minItems: 1,
          items: closed(
            {
              key: CHILD_KEY_SCHEMA,
              template,
              fills: {
                type: "object",
                additionalProperties: { type: "object" },
                description: fieldText("changes-append-fills"),
              },
            },
            ["template", "fills"],
          ),
        },
        items: { type: "array", minItems: 1, description: fieldText("changes-append-items") },
      },
      ["template", "slot"],
    ),
    description:
      "Add children or items after the current ones of slot in the one node of template inside this object, without restating the list. Alone in its update; " +
      "not of an object an earlier entry creates; refuses KST_APPEND_TARGET_NOT_UNIQUE when no node or several match, or slot is not a child list or, with items, a literal list.",
  };
}
/** Where a fill lands; an existing module's `module` or a JSX `parent` may also be `ref`. */
export function catalogPlacementSchemaV1(ref: unknown): object {
  return {
    oneOf: [
      closed(
        {
          kind: { const: "route" },
          path: { ...NONEMPTY_PATH, description: fieldText("placement-route-path") },
          routePath: { type: "string", minLength: 1 },
          parent: SOURCE_ROUTE_REF_SCHEMA_V1,
        },
        ["kind"],
      ),
      closed({ kind: { const: "new-module" }, path: NONEMPTY_PATH }),
      closed({
        kind: { const: "existing-module" },
        module: either(MODULE_REF, ref),
        placement: DECLARATION_PLACEMENT,
      }),
      closed({ kind: { const: "jsx" }, parent: jsxParent(ref), placement: JSX_PLACEMENT }),
    ],
  };
}
/** An assembly's placements by part key, each of `placement`'s shape. */
export function catalogPlacementsSchemaV1(placement: unknown): object {
  return {
    type: "object",
    additionalProperties: placement,
    description: fieldText("catalog-placements"),
  };
}
export const CATALOG_INSTANCE_OVERRIDE_SCHEMA_V1 = Object.freeze({
  type: "boolean",
  description: fieldText("changes-override"),
});
export const CATALOG_ASSEMBLY_RESOLUTIONS_SCHEMA_V1 = Object.freeze({
  type: "object",
  additionalProperties: { enum: ["keep", "take"] },
  description: fieldText("changes-resolutions"),
});
/** A removal's `collections`. */
export const CATALOG_REMOVE_COLLECTIONS_SCHEMA_V1 = Object.freeze({
  const: "remove",
  description: fieldText("application-remove-collections"),
});

const text = { type: "string" };
const strings = { type: "array", items: text };
const path = { type: "string", minLength: 1, maxLength: 512 };
const instanceId = { type: "string", pattern: CATALOG_INSTANCE_ID_PATTERN_V1.source };
const assemblyId = { type: "string", pattern: CATALOG_ASSEMBLY_ID_PATTERN_V1.source };
/** What a removal took and left (`SourceTargetCatalogRemovalV1`). */
export const CATALOG_REMOVAL_SCHEMA_V1 = Object.freeze(
  closed(
    {
      instances: { type: "array", items: instanceId },
      declarations: { type: "array", items: closed({ instance: instanceId, path, name: text }) },
      routes: strings,
      collections: strings,
      references: { const: "advisory" },
      kept: {
        type: "array",
        items: closed({
          path,
          reason: {
            enum: ["code", "assembly-record", "side-effect-import", "area-record", "comments"],
          },
        }),
      },
      menu: {
        type: "array",
        items: closed({ instance: instanceId, how: { enum: ["fills", "code"] } }),
      },
      deadLinks: { type: "array", items: closed({ from: text, to: text }) },
      assembly: closed({
        id: assemblyId,
        removed: strings,
        kept: {
          type: "array",
          items: closed({ part: text, state: { enum: ["collection", "detached", "borrowed"] } }),
        },
      }),
      area: closed({
        slug: text,
        members: {
          type: "array",
          items: closed({ node: text, inferred: { const: "unreachable" } }, ["node"]),
        },
        collections: strings,
      }),
    },
    ["instances", "declarations", "routes", "collections", "kept", "deadLinks"],
  ),
);
