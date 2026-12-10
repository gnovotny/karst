import { InterpError } from "../evaluator/errors";
import type { SharedCallGrant, SharedHostBinding, SharedNfExecutionProfile } from "@karst/nf-core";

declare const hostRegistryBrand: unique symbol;
export interface SharedHostBindingRegistry {
  readonly [hostRegistryBrand]: true;
}
/** Package-internal retained registry evidence. */
export interface SharedHostRegistrySlot {
  readonly bindings: readonly SharedHostBinding[];
  readonly grants: readonly SharedCallGrant[];
  readonly values: ReadonlyMap<string, unknown>;
  /** `sharedHostBindingIdentity` of each installed row, by `sharedHostBindingKey`. */
  readonly identities: ReadonlyMap<string, string>;
  /** `sharedCallGrantIdentity` of each held grant. */
  readonly grantIdentities: ReadonlySet<string>;
}
const REGISTRIES = new WeakMap<SharedHostBindingRegistry, SharedHostRegistrySlot>();
export const sharedHostBindingKey = (row: Pick<SharedHostBinding, "slot" | "profile">): string =>
  `${row.profile}:${row.slot}`;
/**
 * Identities of frozen rows, kept with the row: a frozen row's fields cannot change, and a record
 * successor holds its predecessor's rows, so an edit computes only its new rows' identities.
 */
const IDENTITIES = new WeakMap<object, string>();
function identityOf(row: object, frozen: boolean, compute: () => string): string {
  const known = IDENTITIES.get(row);
  if (known !== undefined) return known;
  const identity = compute();
  if (frozen) IDENTITIES.set(row, identity);
  return identity;
}
export const sharedHostBindingIdentity = (row: SharedHostBinding): string =>
  identityOf(row, Object.isFrozen(row), () =>
    JSON.stringify([
      row.slot,
      row.installedLibraryId,
      row.specifier,
      row.exportName,
      row.profile,
      row.operation,
      row.adapter,
    ]),
  );
export const sharedCallGrantIdentity = (row: SharedCallGrant): string =>
  identityOf(
    row,
    Object.isFrozen(row) && Object.isFrozen(row.from) && Object.isFrozen(row.to),
    () =>
      JSON.stringify([
        row.from.modulePath,
        row.from.localName,
        row.to.modulePath,
        row.to.localName,
        row.targetNodeId,
        row.operation,
        row.adapter,
      ]),
  );

/**
 * Whether a host can install this row at all. Strict rows cross only through the strict data
 * adapter, so a strict live row has no admissible adapter.
 */
function installableSharedHostBinding(binding: SharedHostBinding): boolean {
  return (
    Boolean(binding.installedLibraryId && binding.specifier && binding.exportName) &&
    (binding.profile === "strict"
      ? binding.operation !== "live" && binding.adapter === "strict-data/v1"
      : binding.adapter === "relaxed-live/v1")
  );
}

/**
 * Host-only installation seam. Source descriptors are evidence, never registry handles.
 *
 * `previous`: a registry this host installed earlier. When it holds
 * exactly these rows (same identities in the same order, each value the same object) and these
 * grants, it is returned instead of a new handle, so unit facts qualified against it stay
 * reusable. Every row is still validated.
 */
export function createSharedHostBindingRegistry(
  rows: readonly { readonly binding: SharedHostBinding; readonly value: unknown }[],
  grants: readonly SharedCallGrant[] = [],
  previous?: SharedHostBindingRegistry,
): SharedHostBindingRegistry {
  const values = new Map<string, unknown>();
  const identities = new Map<string, string>();
  const bindings: SharedHostBinding[] = [];
  for (const { binding, value } of rows) {
    const key = sharedHostBindingKey(binding);
    if (
      values.has(key) ||
      !installableSharedHostBinding(binding) ||
      (binding.operation === "call" && typeof value !== "function")
    ) {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "invalid host binding registry row",
      );
    }
    bindings.push(Object.freeze({ ...binding }));
    values.set(key, value);
    identities.set(key, sharedHostBindingIdentity(binding));
  }
  const held = previous === undefined ? undefined : REGISTRIES.get(previous);
  if (held !== undefined && sameRegistry(held, bindings, values, grants)) return previous!;
  const handle = Object.freeze({}) as SharedHostBindingRegistry;
  const granted = grants.map((row) =>
    Object.freeze({
      ...row,
      from: Object.freeze({ ...row.from }),
      to: Object.freeze({ ...row.to }),
    }),
  );
  REGISTRIES.set(handle, {
    bindings: Object.freeze(bindings),
    grants: Object.freeze(granted),
    values,
    identities,
    grantIdentities: new Set(granted.map(sharedCallGrantIdentity)),
  });
  return handle;
}

/** Whether a held registry has exactly these rows, values and grants, in order. */
function sameRegistry(
  held: SharedHostRegistrySlot,
  bindings: readonly SharedHostBinding[],
  values: ReadonlyMap<string, unknown>,
  grants: readonly SharedCallGrant[],
): boolean {
  if (held.bindings.length !== bindings.length || held.grants.length !== grants.length)
    return false;
  for (const [index, binding] of bindings.entries()) {
    const key = sharedHostBindingKey(binding);
    if (
      sharedHostBindingIdentity(held.bindings[index]!) !== sharedHostBindingIdentity(binding) ||
      !Object.is(held.values.get(key), values.get(key))
    )
      return false;
  }
  return grants.every(
    (grant, index) =>
      sharedCallGrantIdentity(held.grants[index]!) === sharedCallGrantIdentity(grant),
  );
}

/**
 * Save-time admission evidence: the policy and installation identity of each installable row, with
 * stand-in values. Each runtime independently binds actual exports. A row no host can install is
 * left out, so qualification refuses its binding with a coded diagnostic instead of this throwing.
 */
export function sharedAdmissionHostRegistry(
  profile: Pick<SharedNfExecutionProfile, "hostBindings" | "callGrants">,
): SharedHostBindingRegistry {
  return createSharedHostBindingRegistry(
    profile.hostBindings.filter(installableSharedHostBinding).map((binding) => ({
      binding,
      value: binding.operation === "call" ? () => undefined : Object.freeze({}),
    })),
    profile.callGrants,
  );
}

/** Internal retained host evidence; structurally copied registry handles have no slot. */
export function sharedHostRegistrySlot(
  registry: SharedHostBindingRegistry,
): SharedHostRegistrySlot | undefined {
  return REGISTRIES.get(registry);
}
