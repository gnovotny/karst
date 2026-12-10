/** Browser modules retain declarations but have no installed server database. */
function unbound(): never {
  throw Object.assign(
    new Error(
      "KST_CAPABILITY_USED_OUTSIDE_REQUEST: database operations require an active admitted server invocation",
    ),
    {
      code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      fault: "user",
      [Symbol.for("solid.SafeError")]: true,
    },
  );
}

export function runInstalledCollectionOperation<T>(_method: string, _options: unknown): Promise<T> {
  return unbound();
}

export function runInstalledCollectionTransaction<T>(_callback: () => Promise<T>): Promise<T> {
  return unbound();
}
