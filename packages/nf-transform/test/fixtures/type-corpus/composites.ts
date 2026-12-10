// Union, intersection, array and tuple types (optional, rest and named members).
export type Union = string | number | null;
export type LeadingBar = | "a" | "b";
export type Intersection = { a: 1 } & { b: 2 };
export type Arr = string[];
export type ReadonlyArr = readonly string[];
export type GenericArr = Array<string>;
export type Tuple = [string, number?, ...boolean[]];
export type Named = [first: string, second?: number, ...rest: boolean[]];
export type Empty = [];
export type RestMiddle = [string, ...number[], boolean];
export type ReadonlyTuple = readonly [string, number];
export type ReservedLabel = [__h_a: string, token: number];
