/** What `collection()` returned, as the collector and the schema emitter read it. */
export interface CollectedCollectionDeclaration {
  readonly name: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly title?: string;
  /** The `access` option as written; the decoder checks it. */
  readonly access?: unknown;
}

/** What an exported app generates from those declarations, by export-root path. */
export type StandaloneSchemaFiles = Readonly<Record<"db/schema.ts" | "karst-env.d.ts", string>>;

/**
 * Where `collection()` finds the collector. `karst/db` and `karst/db/schema-emit` are separate
 * bundles with separate copies of this module; the registered symbol is what they share.
 */
const COLLECTOR: unique symbol = Symbol.for("karst.collection.collector");
const scope = globalThis as unknown as {
  [COLLECTOR]?: CollectedCollectionDeclaration[];
};

/** Keeps the declaration only while a collector is installed; otherwise nothing is retained. */
export function recordCollectionDeclaration(declaration: CollectedCollectionDeclaration): void {
  scope[COLLECTOR]?.push(declaration);
}

/**
 * The declarations `collection()` returned while `load` ran, in call order. Collection covers one
 * `load` at a time: a second collection while one is installed throws, because a shared collector
 * would attribute each load's declarations to both.
 */
export async function collectCollectionDeclarations(
  load: () => unknown,
): Promise<readonly CollectedCollectionDeclaration[]> {
  if (scope[COLLECTOR] !== undefined)
    throw new TypeError("collection declarations are already being collected");
  const declarations: CollectedCollectionDeclaration[] = [];
  scope[COLLECTOR] = declarations;
  try {
    await load();
  } finally {
    delete scope[COLLECTOR];
  }
  return declarations;
}
