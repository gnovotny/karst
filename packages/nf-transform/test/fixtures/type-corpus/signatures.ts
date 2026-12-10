// Function and constructor types; signature parameters reuse value parameter and pattern kinds.
export const KEY = "k";
export function dynamicKey(): "k" {
  return "k";
}
export type Fn = (x: number) => string;
export type Generic = <T, U extends T = T>(x: T, ...rest: U[]) => T;
export type Ctor = new (x: number) => object;
export type AbstractCtor = abstract new () => object;
export type GenericCtor = new <T>(x: T) => T;
export type Patterns = ({ a, b }: { a: number; b: string }, [c, , ...d]: number[], e?: string) => void;
export type NestedPatterns = ({ a: { x }, [KEY]: [y] }: { a: { x: number }; k: number[] }) => void;
// S04 refuses a non-entity computed key such as `dynamicKey()` below the type edge with KST_COMPUTED_TYPE_KEY_UNSUPPORTED
// (HUMAN 2026-10-05; `type-corpus.test.ts`); an entity-name key is admitted.
export type CallBindingKey = ({ [KEY]: [y] }: { k: number[] }) => void;
export type OptionalPattern = ({ a }?: { a: number }) => void;
export type RestPattern = (...[a, b]: [number, string]) => void;
export type ObjectRest = ({ a, ...others }: { a: number; b: string }) => void;
export type ConstTypeParameter = <const T>(x: T) => T;
export type ReservedTypeParameter = <__h_T>(x: __h_T) => __h_T;
export type ThisParam = (this: Window, e: Event) => void;
export type ReservedPrefix = (__h_x: number) => void;
export type NoParams = () => void;
export type ReturnsFn = () => () => void;
