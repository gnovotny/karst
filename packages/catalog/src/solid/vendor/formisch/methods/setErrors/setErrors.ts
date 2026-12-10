// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import {
  type BaseFormStore,
  type FormSchema,
  getFieldStore,
  INTERNAL,
  type RequiredPath,
  type ValidPath,
} from "../../core/index";
import type * as v from "valibot";

/**
 * Set form errors config interface.
 */
export interface SetFormErrorsConfig {
  /**
   * The path to a field. Leave undefined to set form-level errors.
   */
  readonly path?: undefined;
  /**
   * The error messages to set, or null to clear errors.
   */
  readonly errors: [string, ...string[]] | null;
}

/**
 * Set field errors config interface.
 */
export interface SetFieldErrorsConfig<TSchema extends FormSchema, TFieldPath extends RequiredPath> {
  /**
   * The path to the field to set errors on.
   */
  readonly path: ValidPath<v.InferInput<TSchema>, TFieldPath>;
  /**
   * The error messages to set, or null to clear errors.
   */
  readonly errors: [string, ...string[]] | null;
}

/**
 * Sets or clears error messages on the form or a specific field. This is
 * useful for setting custom validation errors that don't come from schema
 * validation.
 *
 * @param form The form store to set errors on.
 * @param config The set errors configuration specifying the path and error messages.
 */
export function setErrors<
  TSchema extends FormSchema,
  TFieldPath extends RequiredPath | undefined = undefined,
>(
  form: BaseFormStore<TSchema>,
  config: TFieldPath extends RequiredPath
    ? SetFieldErrorsConfig<TSchema, TFieldPath>
    : SetFormErrorsConfig,
): void;

export function setErrors(
  form: BaseFormStore,
  config: SetFormErrorsConfig | SetFieldErrorsConfig<FormSchema, RequiredPath>,
): void {
  const internalFieldStore = config.path
    ? getFieldStore(form[INTERNAL], config.path)
    : form[INTERNAL];
  if (internalFieldStore) {
    internalFieldStore.errors.value = config.errors;
  }
}
