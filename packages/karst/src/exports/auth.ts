/** Request identity exists only inside an admitted Karst server execution. */
export function currentUser(): {
  readonly id: string;
  readonly name: string;
  readonly email: string;
} | null {
  throw Object.assign(
    new Error("currentUser is available only inside admitted Karst server execution"),
    { code: "KARST_CAPABILITY_CONTEXT_REQUIRED" },
  );
}

/** Running with rules off exists only inside an admitted Karst server execution. */
export function asSystem<T>(fn: () => T | Promise<T>): Promise<T> {
  void fn;
  throw Object.assign(
    new Error("asSystem is available only inside admitted Karst server execution"),
    { code: "KARST_CAPABILITY_CONTEXT_REQUIRED" },
  );
}
