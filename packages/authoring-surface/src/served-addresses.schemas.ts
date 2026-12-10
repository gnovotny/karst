/**
 * JSON schema of a served authored site address (`servedAddressesV1`): its handle spelling, or the
 * object form `{rosterId, ref}` of an address without one. The definition names are those the
 * schema was first generated with, so every result schema that carries it keeps its exact bytes.
 */
const text = { type: "string", minLength: 1, maxLength: 512 };
const closed = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/**
 * The address schema and the definitions it references, each definition name prefixed with
 * `prefix` so a result's own `$defs` cannot collide with them.
 */
export function servedAddressSchemaV1(prefix: string): {
  readonly value: object;
  readonly definitions: Readonly<Record<string, object>>;
} {
  const ref = (name: string) => ({ $ref: `#/$defs/${prefix}${name}` });
  return {
    value: {
      anyOf: [
        closed({
          rosterId: { type: "string", pattern: "^b3:[0-9a-f]{32}$", minLength: 1, maxLength: 256 },
          ref: ref("AuthoredSiteRef_17"),
        }),
        {
          type: "string",
          pattern: "^(b3:[0-9a-f]{32}):([^#:]+)(?:#([^.#:]+)(?:\\.([^.#:]+))?)?:([^#:]+)$",
        },
      ],
    },
    definitions: {
      // AuthoredSiteRef: the container (a module, or a module or component declaration) and the site id.
      [`${prefix}AuthoredSiteRef_17`]: closed({
        container: { anyOf: [ref("Object_19"), ref("Object_20")] },
        siteId: text,
      }),
      [`${prefix}Object_19`]: closed({ kind: { const: "module" }, modulePath: text }),
      [`${prefix}Object_20`]: closed({
        kind: { const: "declaration" },
        declaration: { anyOf: [ref("Object_22"), ref("Object_23")] },
      }),
      [`${prefix}Object_22`]: closed({
        scope: { const: "module" },
        modulePath: text,
        localName: text,
      }),
      [`${prefix}Object_23`]: closed({
        scope: { const: "component" },
        modulePath: text,
        componentName: text,
        localName: text,
      }),
    },
  };
}
