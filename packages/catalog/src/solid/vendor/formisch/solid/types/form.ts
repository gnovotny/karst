// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import type { BaseFormStore, FormSchema } from "../../core/index";

/**
 * Form store interface.
 */
export interface FormStore<TSchema extends FormSchema = FormSchema> extends BaseFormStore<TSchema> {
  /**
   * Whether the form is currently submitting.
   */
  readonly isSubmitting: boolean;
  /**
   * Whether the form has been submitted.
   */
  readonly isSubmitted: boolean;
  /**
   * Whether the form is currently validating.
   */
  readonly isValidating: boolean;
  /**
   * Whether any field in the form has been touched.
   */
  readonly isTouched: boolean;
  /**
   * Whether any field in the form has been edited.
   */
  readonly isEdited: boolean;
  /**
   * Whether any field in the form differs from its initial value.
   */
  readonly isDirty: boolean;
  /**
   * Whether the form is valid according to the schema.
   */
  readonly isValid: boolean;
  /**
   * The current error messages of the form.
   *
   * Hint: This property only contains validation errors at the root level
   * of the form. To get all errors from all fields, use `getDeepErrors`.
   */
  readonly errors: [string, ...string[]] | null;
}
