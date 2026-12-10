export { isModuleScopeSlot, moduleScopeBindingName, moduleScopeSlot } from "@karst/atlas";

/**
 * What a reader gets from a module scope that is still evaluating. The scope is not entered a
 * second time, as an ES module in an import cycle is not. A reader that takes no name (it only
 * needs the scope's statements to run, which they do before the first reader finishes) proceeds.
 * Taking a name throws, as an ES binding does before its initialization: the record that holds
 * it does not exist until the scope's last statement has run.
 *
 * `opening` is every scope whose evaluation is on the stack, outermost first. When `slot` is the
 * innermost, the reader is code that scope's own statements called (a module-scope call of a
 * function of the same file); otherwise another scope's evaluation reached back: an import cycle.
 */
export function unfinishedModuleScope(slot: string, opening: Iterable<string>): object {
  const reason =
    [...opening].at(-1) === slot ? "code its own statements called reads it" : "import cycle";
  return new Proxy(Object.freeze({}), {
    get(_record, name) {
      if (typeof name !== "string") return undefined;
      // The record's keys are emitted names: the authored name and a file tag.
      const authored = name.replace(/\$[0-9a-f]+$/u, "");
      throw new ReferenceError(
        `Cannot access '${authored}' of ${slot} before initialization: its module scope is still evaluating (${reason})`,
      );
    },
  });
}

/** The members of a generated Router that authored code reads through its slot handle. */
const ROUTER_MEMBERS = ["paths", "match", "routes", "config"] as const;

/**
 * A slot definition's Router members, read through the slot's handle: a generated Router's
 * `paths` as `Router.paths` in an importer or in its own module (`export const { paths } =
 * Router`). Each reads `definition()` when read, so a patch's successor shows; `paths` is one
 * stand-in per handle that reads the current definition's `paths` on each use, so a value taken
 * once (while the module scope evaluated) follows a patch too, and taking it builds no Router. A
 * name the handle already has (or authored code assigned) keeps the handle's. Call it again when
 * the definition is written: it adds only names the handle lacks. A frozen or sealed handle
 * (authored code froze it) shows none.
 */
export function showSlotDefinitionMembers(handle: object, definition: () => unknown): void {
  if (!Object.isExtensible(handle)) return;
  const current = definition();
  if (typeof current !== "function" && (typeof current !== "object" || current === null)) return;
  const member = (name: string): unknown => {
    const value = definition();
    return typeof value === "function" || (typeof value === "object" && value !== null)
      ? (value as Record<string, unknown>)[name]
      : undefined;
  };
  for (const name of ROUTER_MEMBERS) {
    if (
      !Object.prototype.hasOwnProperty.call(current, name) ||
      Object.prototype.hasOwnProperty.call(handle, name)
    )
      continue;
    let paths: unknown;
    const pathsStandIn = () =>
      (paths ??= new Proxy(() => {}, {
        get: (_target, key) => Reflect.get(member("paths") as object, key),
        apply: (_target, self, args) =>
          Reflect.apply(member("paths") as (...args: unknown[]) => unknown, self, args),
      }));
    Object.defineProperty(handle, name, {
      get: name === "paths" ? pathsStandIn : () => member(name),
      set: (value: unknown) => {
        Object.defineProperty(handle, name, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      },
      configurable: true,
    });
  }
}
