// Type literal members: property, method, getter, setter, index, call and construct signatures.
export const KEY = "key";
export const NS = { other: "other" } as const;
export function dynamicKey(): "dynamic" {
  return "dynamic";
}

export type Members = {
  readonly a: string;
  b?: number;
  "quoted-name": boolean;
  42: string;
  m(x: number): void;
  opt?(): void;
  gen<T>(x: T): T;
  (x: string): number;
  new (x: string): Members;
  readonly [k: string]: unknown;
  get g(): string;
  set g(v: string);
  get untyped();
  set untyped(v: number);
  get "quoted-accessor"(): string;
  readonly __h_member: 1;
  token: 2;
};
export type Computed = {
  [KEY]: string;
  [NS.other]?: number;
  [Symbol.iterator](): Iterator<number>;
  ["literal"]: 1;
  [7]: 2;
};
// An accessor signature's computed name: an entity name is admitted. S04 refuses a non-entity name
// such as `dynamicKey()` with KST_COMPUTED_TYPE_KEY_UNSUPPORTED (HUMAN 2026-10-05; `type-corpus.test.ts`).
export type DynamicAccessor = { get [KEY](): string };
export type EmptyLiteral = {};
export type IndexKeys = { [k: `data-${string}`]: string; [s: symbol]: number };
export type Overloads = { m(x: string): string; m(x: number): number };
export interface InterfaceMembers {
  readonly a: string;
  m(x: number): void;
  (x: string): number;
  new (x: string): InterfaceMembers;
  [k: number]: string;
  get g(): string;
  set g(v: string);
  [KEY]: string;
}
