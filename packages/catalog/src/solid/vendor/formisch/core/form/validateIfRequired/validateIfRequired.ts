// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import { getFieldBool } from "../../field/index";
import { untrack } from "../../framework/index";
import type { InternalFieldStore, InternalFormStore, ValidationMode } from "../../types/index";
import { validateFormInput } from "../validateFormInput/validateFormInput";

/**
 * Validates the form input if required based on the validation mode and form
 * state. Determines whether to use initial validation mode, revalidation mode,
 * or skip validation entirely.
 *
 * @param internalFormStore The form store to validate.
 * @param internalFieldStore The field store that triggered validation.
 * @param validationMode The validation mode that triggered this check.
 */
export function validateIfRequired(
  internalFormStore: InternalFormStore,
  internalFieldStore: InternalFieldStore,
  validationMode: ValidationMode,
): void {
  if (
    validationMode ===
    (internalFormStore.validate === "initial" ||
    (internalFormStore.validate === "submit"
      ? untrack(() => internalFormStore.isSubmitted.value)
      : untrack(() => getFieldBool(internalFieldStore, "errors")))
      ? internalFormStore.revalidate
      : internalFormStore.validate)
  ) {
    validateFormInput(internalFormStore);
  }
}
