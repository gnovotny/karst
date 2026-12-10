// Type predicates: `x is T`, `asserts x is T`, `asserts x`, `this is T`, `asserts this`.
export function isString(x: unknown): x is string {
  return typeof x === "string";
}
export function assertString(x: unknown): asserts x is string {
  if (typeof x !== "string") throw new Error("not a string");
}
export function assertTruthy(x: unknown): asserts x {
  if (!x) throw new Error("falsy");
}
export type Guard = (x: unknown) => x is number;
export type ThisGuards = {
  isReady(): this is { ready: true };
  check(): asserts this is { ok: true };
  ensure(): asserts this;
};
