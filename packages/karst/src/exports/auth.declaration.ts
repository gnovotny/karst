/**
 * Authoring type authority for the reserved `karst/auth` capability module.
 * Production resolves this specifier to a publisher-minted, request-scoped
 * module; this package intentionally supplies no runtime implementation.
 */
/**
 * The signed-in caller, or null signed out. `name` is empty when the account was created without one;
 * `email` is the address the account signed up with.
 */
export declare function currentUser(): {
  readonly id: string;
  readonly name: string;
  readonly email: string;
} | null;
/**
 * Runs `fn` with collection rules off until it settles; writes still validate and record change
 * facts. It refuses KST_AS_SYSTEM_REFUSED in a strict module and in a non-author's program.
 */
export declare function asSystem<T>(fn: () => T | Promise<T>): Promise<T>;
