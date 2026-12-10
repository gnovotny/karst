import { InterpError, isInterpError } from "./errors";
import { rebuildIn, refuseStrictCrossingPrototype } from "./freeze";
import { isHostHandle } from "./handle";
import { isNativePromise } from "./native-promise";
import { isRelaxedMinted, isStrictMinted } from "./live-brand";
import { AUTHORED_DATE, authoredDateEpochMs } from "./stdlib";
import { isAuthoredMapInstance, isAuthoredSetInstance, isClosure, isMethodRef } from "./values";

const dateGetTime = Date.prototype.getTime;

/** Epoch ms of a host `Date` (internal-slot test, not `instanceof` or the tag); undefined otherwise. */
function hostDateEpoch(value: object): number | undefined {
  try {
    return dateGetTime.call(value as Date);
  } catch {
    return undefined;
  }
}

/**
 * Strict grant data ABI into strict code: ordinary graphs copy/freeze; executable or live accessors
 * refuse. A host `Date` (a `karst/db` date field) becomes a frozen interpreter-owned Date with the
 * same epoch.
 */
export function copyStrictCrossingData<T>(value: T): T {
  return copyStrictData(value, false);
}

/**
 * The same ABI out of strict code: a Date of either kind becomes a new host `Date` with the same
 * epoch, since an interpreter-owned Date would reach the host as an empty object.
 */
export function copyStrictOutbound<T>(value: T): T {
  return copyStrictData(value, true);
}

function copyStrictData<T>(value: T, outbound: boolean): T {
  try {
    const pending: unknown[] = [value];
    const seen = new WeakSet<object>();
    const dates = new WeakMap<object, object>();
    while (pending.length > 0) {
      const item = pending.pop();
      if (item === null || (typeof item !== "object" && typeof item !== "function")) continue;
      if (isHostHandle(item)) continue;
      if (isRelaxedMinted(item))
        throw new InterpError(
          "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
          "relaxed handle cannot enter strict execution",
        );
      if (isStrictMinted(item)) continue;
      if (typeof item === "function" || isClosure(item) || isMethodRef(item)) {
        throw new InterpError(
          "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
          "executable relaxed value cannot enter strict execution",
        );
      }
      if (seen.has(item)) continue;
      seen.add(item);
      if (isAuthoredSetInstance(item) || isAuthoredMapInstance(item))
        throw new InterpError(
          "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
          "a Set or Map cannot cross the strict boundary; pass an array of its entries",
        );
      const hostEpoch = hostDateEpoch(item);
      const epoch = outbound ? (hostEpoch ?? authoredDateEpochMs(item)) : hostEpoch;
      if (epoch !== undefined) {
        dates.set(
          item,
          outbound
            ? new Date(epoch)
            : Object.freeze((AUTHORED_DATE as (ms: number) => object)(epoch)),
        );
        continue;
      }
      refuseStrictCrossingPrototype(item);
      const descriptors = Object.getOwnPropertyDescriptors(item);
      for (const key of Reflect.ownKeys(descriptors)) {
        const descriptor = descriptors[key as keyof typeof descriptors]!;
        if (!("value" in descriptor))
          throw new InterpError(
            "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
            "live accessor cannot enter strict execution",
          );
        pending.push(descriptor.value);
      }
    }
    return rebuildIn(value, dates, true);
  } catch (error) {
    if (isInterpError(error)) throw error;
    throw new InterpError(
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      "value cannot cross the strict data adapter",
    );
  }
}

const grantPromises = new WeakSet<object>();
const IntrinsicPromise = Promise;
const promiseThen = Promise.prototype.then;

/** Whether `value` is the eventual result `callStrictDataGrant` minted. */
export function isStrictGrantPromise(value: unknown): value is Promise<unknown> {
  return typeof value === "object" && value !== null && grantPromises.has(value);
}

/** A host promise that settles with an already outbound value, as a grant promise. */
export function strictGrantPromiseOf(result: Promise<unknown>): Promise<unknown> {
  const settled = new IntrinsicPromise((resolve, reject) => {
    void Reflect.apply(promiseThen, result, [resolve, reject]);
  });
  Object.freeze(settled);
  grantPromises.add(settled);
  return settled;
}

/**
 * Strict call grant ABI for a host capability: arguments cross as copied/frozen data, and so does
 * the result. An asynchronous capability (`karst/db`) returns a host Promise, which the copy
 * cannot rebuild; strict code receives instead a frozen intrinsic Promise of the copied/frozen
 * settled value. Strict code cannot await or continue it, so it can only pass it on; the settled
 * value reaches only the host.
 */
export function callStrictDataGrant(callee: Function, args: readonly unknown[]): unknown {
  const result: unknown = Reflect.apply(callee, undefined, copyStrictOutbound(args));
  if (!isNativePromise(result)) return copyStrictCrossingData(result);
  const settled = new IntrinsicPromise((resolve, reject) => {
    void Reflect.apply(promiseThen, result, [
      (value: unknown) => {
        try {
          resolve(copyStrictOutbound(value));
        } catch (error) {
          reject(error);
        }
      },
      reject,
    ]);
  });
  Object.freeze(settled);
  grantPromises.add(settled);
  return settled;
}
