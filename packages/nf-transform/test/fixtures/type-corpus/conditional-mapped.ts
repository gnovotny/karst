// Conditional types with infer, and mapped types with modifiers and `as` clauses.
export type IsString<T> = T extends string ? true : false;
export type Elem<T> = T extends Array<infer U> ? U : never;
export type Head<T> = T extends [infer H extends string, ...unknown[]] ? H : never;
export type Nested<T> = T extends string ? "s" : T extends number ? "n" : "o";
export type Distribute<T> = [T] extends [never] ? true : false;
export type Partial2<T> = { [K in keyof T]?: T[K] };
export type Mutable<T> = { -readonly [K in keyof T]-?: T[K] };
export type Plus<T> = { +readonly [K in keyof T]+?: T[K] };
export type Getters<T> = { [K in keyof T as `get${Capitalize<K & string>}`]: () => T[K] };
export type Filter<T> = { [K in keyof T as T[K] extends string ? K : never]: T[K] };
export type ReservedInfer<T> = T extends Array<infer __h_U> ? __h_U : never;
export type ReservedMappedKey<T> = { [__h_K in keyof T]: T[__h_K] };
