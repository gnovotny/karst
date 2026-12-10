/**
 * Typed opaque host handles (#62).
 * Hands interpreted code a host-owned reference without exposing any host object:
 * frozen property-less object on an interpreter-owned prototype; meaning lives
 * host-side in a module-private WeakMap. Prototype walks terminate here;
 * identity is per-mint; forgery is impossible (plain objects are not registered).
 */
export interface HostHandleMeta {
  readonly brand: string;
  readonly epoch: number;
  readonly key: unknown;
}
export type HostHandle = object;

const HANDLE_PROTO: object = Object.freeze(Object.create(null) as object);
const META = new WeakMap<object, HostHandleMeta>();

export function mintHostHandle(meta: HostHandleMeta): HostHandle {
  const handle = Object.freeze(Object.create(HANDLE_PROTO) as object);
  META.set(handle, Object.freeze({ brand: meta.brand, epoch: meta.epoch, key: meta.key }));
  return handle;
}
export function hostHandleMeta(value: unknown): HostHandleMeta | undefined {
  return typeof value === "object" && value !== null ? META.get(value) : undefined;
}
export function isHostHandle(value: unknown): boolean {
  return hostHandleMeta(value) !== undefined;
}
