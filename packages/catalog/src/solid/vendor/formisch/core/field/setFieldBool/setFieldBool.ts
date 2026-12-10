// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import { batch, untrack } from "../../framework/index";
import type { InternalFieldStore } from "../../types/index";
import { walkFieldStore } from "../walkFieldStore/index";

/**
 * Sets the specified boolean property for the field store and all nested
 * children. Recursively updates arrays and objects.
 *
 * @param internalFieldStore The field store to update.
 * @param type The boolean property type to set.
 * @param bool The boolean value to set.
 */
export function setFieldBool(
  internalFieldStore: InternalFieldStore,
  type: "isTouched" | "isDirty",
  bool: boolean,
): void {
  // Batch all state updates for optimal reactivity performance
  batch(() => {
    // Untracked to avoid subscribing a surrounding reactive scope to the
    // form structure
    untrack(() => {
      // Set property on each field store
      walkFieldStore(internalFieldStore, (internalFieldStore) => {
        internalFieldStore[type].value = bool;
      });
    });
  });
}
