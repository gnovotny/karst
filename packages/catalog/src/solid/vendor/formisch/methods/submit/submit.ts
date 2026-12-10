// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import { type BaseFormStore, INTERNAL } from "../../core/index";

/**
 * Programmatically requests form submission by calling the native
 * `requestSubmit()` method on the underlying form element.
 *
 * @param form The form store to submit.
 */
export function submit(form: BaseFormStore): void {
  form[INTERNAL].element?.requestSubmit();
}
