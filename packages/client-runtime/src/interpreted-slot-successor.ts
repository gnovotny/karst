import type { NfRecordId, NativeServerIdentitiesV1, SlotId } from "@karst/atlas";
import type { ClientGraphTransaction } from "./application-client";
import { admittedServerOperationPreAcceptError, callableKeyOf } from "./image/server-identities";

/**
 * Loader-owned binders one interpreted slot registration receives while its patch is prepared.
 * They are the binders a generated slot module reads from its execution
 * context, behind `interpretedSlotPorts`, and they commit or abort with the client patch
 * transaction. Their inputs are the linked records' shapes, which name reference ids.
 */
export interface InterpretedSlotPorts {
  /**
   * Closed binding to an operation closure (`_$bindAdmittedServerOperation`): a linked record's
   * `{serverReferenceId}` behind `interpretedSlotPorts`, a compiled stub's `{callableKey}` otherwise.
   */
  readonly bindServerOperation: (
    binding: unknown,
  ) => (...args: readonly unknown[]) => Promise<unknown>;
  /** Closed Managed Router action identity to its closure (`_$bindManagedRouterAction`). */
  readonly bindManagedRouterAction: (
    binding: unknown,
  ) => (...args: readonly unknown[]) => Promise<unknown>;
  /**
   * Native Router query plan to its correlator (`_$bindNativeRouterQuery`), scoped to this slot:
   * a plan binds only in the slot named by its `ownerSlot`.
   */
  readonly bindNativeRouterQuery: (
    plan: unknown,
  ) => (publicQuery: unknown) => (...args: readonly unknown[]) => Promise<unknown>;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * The ports one interpreted record's slots receive. Its linked records name server callables by
 * reference id, while the binders take compiled stubs' source keys: each record binding is
 * translated through `identities`, the table of the release the records belong to. A reference
 * that table does not serve refuses KST_SERVER_TRANSPORT_UNAVAILABLE pre-accept; any other shape reaches the binder,
 * which refuses it.
 */
export function interpretedSlotPorts(
  binders: InterpretedSlotPorts,
  identities: NativeServerIdentitiesV1 | undefined,
): InterpretedSlotPorts {
  const keyOf = (serverReferenceId: unknown): string => {
    const key =
      typeof serverReferenceId === "string"
        ? callableKeyOf(identities, serverReferenceId)
        : undefined;
    if (key === undefined) throw admittedServerOperationPreAcceptError();
    return key;
  };
  return Object.freeze({
    bindServerOperation: (binding: unknown) => {
      const row = recordOf(binding);
      return binders.bindServerOperation(
        row === undefined ? binding : Object.freeze({ callableKey: keyOf(row.serverReferenceId) }),
      );
    },
    bindManagedRouterAction: (binding: unknown) => {
      const row = recordOf(binding);
      return binders.bindManagedRouterAction(
        row === undefined
          ? binding
          : Object.freeze({
              actionProjectionId: row.actionProjectionId,
              declarationSiteId: row.declarationSiteId,
              callableKey: keyOf(row.serverReferenceId),
              ...(Object.hasOwn(row, "delivery") ? { delivery: row.delivery } : {}),
            }),
      );
    },
    bindNativeRouterQuery: (plan: unknown) => {
      const row = recordOf(plan);
      return binders.bindNativeRouterQuery(
        row === undefined
          ? plan
          : Object.freeze({
              ownerSlot: row.ownerSlot,
              querySiteId: row.querySiteId,
              queryId: row.queryId,
              sourceCallableKey: keyOf(row.sourceServerReferenceId),
              routerKey: row.routerKey,
              arguments: row.arguments,
              result: row.result,
            }),
      );
    },
  });
}

/** One interpreted slot of a successor record. */
export interface InterpretedSlotRegistration {
  /**
   * What the slot's body reads. The loader re-lands the slot only when this differs from the key
   * it last landed there (or the slot failed in a covered predecessor, or the successor replaces
   * the instance). An entry slot's key is its entry id: its body only names the entry, and the
   * interpreter's in-place update re-runs a changed entry's views. A module-scope slot's key is
   * its unit id, so it re-lands on any change to the unit. Its ESM readers re-run because the
   * release's ESM half writes their own slots, not because of this re-land.
   */
  readonly key: string;
  /**
   * True when `register` builds new transport cells (operation stubs, native query and Router
   * action bindings) through `ports`; false when it keeps the running unit's cells, whose
   * transport rows are unchanged. The loader's native query transaction drops the predecessor
   * query adapters only of slots that bind.
   */
  readonly bindsTransport: boolean;
  /**
   * Returns the body `_$define` registers for the slot, building the slot's cross-host stubs
   * through `ports`. The loader calls it at most once per patch, while the patch is prepared, and
   * never imports a module for it. The body becomes reachable through `_$ref` only when the
   * patch reveals.
   */
  readonly register: (ports: InterpretedSlotPorts) => unknown;
}

/**
 * The interpreted half of one client patch: what the install operation hands the patch loader
 * beside the release's `PatchManifest`.
 *
 * The loader derives its continuity rerun set from this: the re-landed slots plus `removed`
 * re-run on reveal and on rollback, exactly as changed and removed ESM slots do. Unchanged slots
 * keep their bodies; `graph` moves them to the successor record.
 */
export interface InterpretedSlotSuccessor {
  /**
   * Successor NF record id. A release applies it only when `manifest.interpreted.record.hash`
   * names it. Null: the retirement of the running instance, for a release that names no record
   * (every module became ESM); it has no slots, removes every running interpreted slot and
   * disposes the running instance at commit.
   */
  readonly recordId: NfRecordId | null;
  /**
   * True when the install found that the running instance cannot take the successor in place
   * (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: modules, a non-declaration module statement, the external roster or profile changed,
   * or a mounted entry is gone): `graph` mounts a fresh instance and retires the running one at
   * commit, so the loader re-lands and re-runs every slot, unchanged units included. Otherwise only
   * slots whose `key` changed re-land; a KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE at reveal (the update guard stopped the re-run)
   * fails the reveal, restores the predecessor and reloads the document exactly into the successor.
   */
  readonly replacesInstance?: boolean;
  /**
   * Every interpreted slot of the successor record: entry slots and module-scope slots. Complete,
   * because `graph` replaces the whole interpreted contribution set.
   */
  readonly slots: ReadonlyMap<SlotId, InterpretedSlotRegistration>;
  /** Interpreted slots of the running record that the successor no longer has. */
  readonly removed: readonly SlotId[];
  /**
   * The staged graph transaction (`ClientStore.stage`'s `prepare`). The loader calls it
   * once at reveal, applies it before any successor body runs, commits it after the structural
   * patch commits, and aborts it when the reveal fails or the patch is dropped.
   */
  readonly graph: () => ClientGraphTransaction;
}
