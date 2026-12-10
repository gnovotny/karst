/** Types of the project fixtures in `visual-editor-fixtures.mjs`, for TypeScript tests that import them. */
export const SMALL_APP: string;
export const SMALL_CARD: string;
export const LIST_ITEMS: number;
export const HEAVY_APP: string;
export const HEAVY_ROW: string;
export const APP_PARENT: {
  readonly kind: "component";
  readonly path: string;
  readonly name: string;
};
export const lastInApp: {
  readonly kind: "jsx";
  readonly parent: typeof APP_PARENT;
  readonly placement: { readonly kind: "last" };
};
export const CATALOG_WRITES: readonly (readonly Record<string, unknown>[])[];
export const CONFIGURATION: Record<string, unknown>;
export const TSCONFIG: Record<string, unknown>;
