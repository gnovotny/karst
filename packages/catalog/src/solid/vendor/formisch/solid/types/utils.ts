// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
/**
 * Constructs a type that is maybe a getter function.
 */
export type MaybeGetter<TValue> = TValue | (() => TValue);
