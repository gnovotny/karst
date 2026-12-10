import {
  CATALOG_COMPONENT_CLASSES,
  CATALOG_COMPONENT_ROOTS,
  CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE,
  type CatalogComponentClassesV1,
  type CatalogComponentRootV1,
} from "@karst/catalog/component-classes";
import {
  CATALOG_CANDIDATE_STYLE_CONTRACT,
  closeSessionCatalogStyleContract,
  type CatalogCandidateStyleContract,
} from "@karst/style-engine/catalog-style-contract";

import { exactOwnRecord } from "./atomic-store.js";

/**
 * The generated catalog values the service reads per session. A swap
 * replaces them with the regenerated files' values; otherwise they are the static imports.
 */
export interface SessionCatalogValuesV1 {
  readonly styleContract: CatalogCandidateStyleContract;
  readonly componentClasses: Readonly<Partial<Record<string, CatalogComponentClassesV1>>>;
  readonly componentRoots: Readonly<Partial<Record<string, CatalogComponentRootV1>>>;
  readonly componentsRenderingChildrenOnce: readonly string[];
}

export const STATIC_SESSION_CATALOG_VALUES_V1: SessionCatalogValuesV1 = Object.freeze({
  styleContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
  componentClasses: CATALOG_COMPONENT_CLASSES,
  componentRoots: CATALOG_COMPONENT_ROOTS,
  componentsRenderingChildrenOnce: CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE,
});

const string = (value: unknown, at: string): string => {
  if (typeof value !== "string") throw new TypeError(`${at} must be a string`);
  return value;
};
const boolean = (value: unknown, at: string): boolean => {
  if (typeof value !== "boolean") throw new TypeError(`${at} must be a boolean`);
  return value;
};

/** A plain object with any string keys, each value closed by `close`. */
function recordOf<T>(
  value: unknown,
  at: string,
  close: (row: unknown, key: string, at: string) => T,
): Readonly<Record<string, T>> {
  const keys =
    value !== null && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
  const record = exactOwnRecord(value, [], keys, at);
  return Object.freeze(
    Object.fromEntries(keys.map((key) => [key, close(record[key], key, `${at}.${key}`)])),
  );
}

function componentClasses(value: unknown, key: string, at: string): CatalogComponentClassesV1 {
  const row = exactOwnRecord(
    value,
    ["component", "base", "variants", "defaults", "mergesCallerClassLast", "callerClassOnRoot"],
    [],
    at,
  );
  if (row.component !== key) throw new TypeError(`${at}.component must be ${JSON.stringify(key)}`);
  return Object.freeze({
    component: key,
    base: string(row.base, `${at}.base`),
    variants: recordOf(row.variants, `${at}.variants`, (values, _prop, path) =>
      recordOf(values, path, (classes, _value, inner) => string(classes, inner)),
    ),
    defaults: recordOf(row.defaults, `${at}.defaults`, (text, _prop, path) => string(text, path)),
    mergesCallerClassLast: boolean(row.mergesCallerClassLast, `${at}.mergesCallerClassLast`),
    callerClassOnRoot: boolean(row.callerClassOnRoot, `${at}.callerClassOnRoot`),
  });
}

function componentRoot(value: unknown, key: string, at: string): CatalogComponentRootV1 {
  const row = exactOwnRecord(
    value,
    ["component"],
    ["rootTag", "rootPolymorphic", "childrenTag", "childrenPolymorphic"],
    at,
  );
  if (row.component !== key) throw new TypeError(`${at}.component must be ${JSON.stringify(key)}`);
  return Object.freeze({
    component: key,
    ...(row.rootTag === undefined ? {} : { rootTag: string(row.rootTag, `${at}.rootTag`) }),
    ...(row.rootPolymorphic === undefined
      ? {}
      : { rootPolymorphic: boolean(row.rootPolymorphic, `${at}.rootPolymorphic`) }),
    ...(row.childrenTag === undefined
      ? {}
      : { childrenTag: string(row.childrenTag, `${at}.childrenTag`) }),
    ...(row.childrenPolymorphic === undefined
      ? {}
      : { childrenPolymorphic: boolean(row.childrenPolymorphic, `${at}.childrenPolymorphic`) }),
  });
}

/**
 * Closes catalog values received as JSON (the watcher's regenerated files over IPC). The style
 * contract is closed with its content hashes checked; the component tables are closed by shape.
 * Anything else throws: `KST_STYLE_COMPILER_PIN_MISMATCH` for the contract, a TypeError for the tables.
 */
export function closeSessionCatalogValuesV1(input: unknown): SessionCatalogValuesV1 {
  const at = "session catalog values";
  const row = exactOwnRecord(
    input,
    ["styleContract", "componentClasses", "componentRoots", "componentsRenderingChildrenOnce"],
    [],
    at,
  );
  const once = row.componentsRenderingChildrenOnce;
  if (!Array.isArray(once))
    throw new TypeError(`${at}.componentsRenderingChildrenOnce must be an array`);
  return Object.freeze({
    styleContract: closeSessionCatalogStyleContract(row.styleContract),
    componentClasses: recordOf(row.componentClasses, `${at}.componentClasses`, componentClasses),
    componentRoots: recordOf(row.componentRoots, `${at}.componentRoots`, componentRoot),
    componentsRenderingChildrenOnce: Object.freeze(
      once.map((name, index) => string(name, `${at}.componentsRenderingChildrenOnce[${index}]`)),
    ),
  });
}
