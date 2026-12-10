// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
/**
 * Signal interface.
 */
export interface Signal<T> {
  /**
   * The value of the signal.
   */
  value: T;
}

/**
 * Batch interface.
 */
export interface Batch {
  <T>(fn: () => T): T;
}

/**
 * Untrack interface.
 */
export interface Untrack {
  <T>(fn: () => T): T;
}
