// keyof / readonly / unique operators and indexed access.
export type Keys<T> = keyof T;
export type Ro = readonly number[];
export const tag: unique symbol = Symbol();
export type Indexed<T extends { a: unknown }> = T["a"];
export type ByKey<T, K extends keyof T> = T[K];
export type Element<T extends readonly unknown[]> = T[number];
export type Chained<T extends { a: { b: unknown } }> = T["a"]["b"];
