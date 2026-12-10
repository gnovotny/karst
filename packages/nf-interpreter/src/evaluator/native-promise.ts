import { InterpError } from "./errors";

/**
 * Non-observing engine certificate for the external-ESM Promise channel.
 * Loaded without a static `node:` import so the shared interpreter barrel
 * remains browser-bundlable; linked NF executes in the Node Worker. An absent
 * certificate fails closed for object returns instead of probing `then`, which
 * would attach reactions and run constructor / Symbol.species machinery.
 */
const hostIsPromise: ((value: unknown) => boolean) | undefined = (() => {
  try {
    const getBuiltin = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } })
      .process?.getBuiltinModule;
    if (typeof getBuiltin !== "function") return undefined;
    const util = getBuiltin("node:util") as {
      types?: { isPromise?: (candidate: unknown) => boolean };
    };
    const isPromise = util?.types?.isPromise;
    return typeof isPromise === "function" ? (value: unknown) => isPromise(value) : undefined;
  } catch {
    return undefined;
  }
})();

/** Internal-slot Promise test. It does not observe settlement or user properties. */
export function isNativePromise(value: unknown): value is Promise<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  if (hostIsPromise === undefined) {
    throw new InterpError(
      "KST_INTERPRETER_EVALUATION_INVALID",
      "linked external Promise brand checker is unavailable",
    );
  }
  return hostIsPromise(value);
}
