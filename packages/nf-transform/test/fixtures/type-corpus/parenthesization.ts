// Precedence cases: the TypeScript printer keeps authored parentheses today; S04 prints by precedence.
export const config = { a: 1, b: "x" };
export const list = [1, 2, 3];
type A = { a: 1 };
type B = { b: 1 };

// `infer U extends X` in a conditional's extends clause, and as a conditional's check type.
export type InferConstraint<T> = T extends [infer U extends string] ? U : never;
export type InferParenthesized<T> = T extends (infer U extends string) ? U : never;
export type InferCheck<T> = T extends [(infer U extends string) extends "a" ? 1 : 0] ? U : never;
export type InferCheckBare<T> = T extends [(infer U) extends "a" ? 1 : 0] ? U : never;
export type InferCheckUnparenthesized<T> = T extends [infer U extends "a" ? 1 : 0] ? U : never;
export type InferArray<T> = T extends (infer U)[] ? U : never;

// Function and constructor types inside unions, intersections and arrays.
export type FnInUnion = (() => void) | string;
export type FnLastInUnion = string | (() => void);
export type FnInArray = (() => void)[];
export type CtorInUnion = (new () => A) | null;
export type CtorInArray = (new () => A)[];
export type FnInIntersection = ((x: number) => void) & { tag: 1 };
export type FnReturnsUnion = () => string | number;
export type FnReturnsFnUnion = () => (() => void) | string;

// Operands of keyof.
export type KeyofUnion = keyof (A | B);
export type KeyofArray = (keyof A)[];
export type KeyofOfArray = keyof A[];
export type KeyofIndexed = keyof A["a"];
export type ReadonlyUnionArray = readonly (string | number)[];

// Conditionals nested in an extends clause, check type, branches and arrays.
export type NestedExtends<T, U> = T extends (U extends string ? 1 : 0) ? true : false;
export type NestedCheck<T> = (T extends string ? 1 : 0) extends 1 ? true : false;
export type CondArray<T> = (T extends string ? 1 : 0)[];
export type CondInUnion<T> = (T extends string ? 1 : 0) | null;

// Unions and intersections mixed.
export type UnionInIntersection = (A | B) & { c: 1 };
export type IntersectionInUnion = (A & B) | null;
export type UnionArray = (string | number)[];
export type Redundant = (string);
export type RedundantNested = ((A));
export type IndexedUnion = (A | B)["a" & keyof (A | B)];

// Operands of typeof (type queries are admitted in value-side slots only).
export const keys: keyof typeof config = "a";
export const keysArray: (keyof typeof config)[] = ["a"];
export const element: (typeof list)[number] = 1;
export const queried: typeof config.a = 1;
export const queriedUnion: typeof config | null = null;
export const queriedArray: (typeof config)[] = [];
