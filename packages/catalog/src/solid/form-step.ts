import {
  getDeepErrorEntries,
  setErrors,
  validate,
  type FormSchema,
} from "./vendor/formisch/solid/index";
import { INTERNAL, type BaseFormStore } from "./vendor/formisch/core/index";

/** Validate the whole schema, retaining only errors under the current step's paths. */
export async function validateFormStep<TSchema extends FormSchema>(
  form: BaseFormStore<TSchema>,
  paths: readonly (readonly (string | number)[])[],
): Promise<boolean> {
  // Input writes, resets and newer validations invalidate this exact attempt.
  const validationId = form[INTERNAL].validationId + 1;
  await validate(form);
  if (form[INTERNAL].validationId !== validationId) return false;
  let valid = true;
  for (const entry of getDeepErrorEntries(form)) {
    // An error on either an ancestor or descendant blocks the selected field.
    if (
      entry.path.length === 0 ||
      paths.some((path) =>
        path
          .slice(0, Math.min(path.length, entry.path.length))
          .every((part, index) => entry.path[index] === part),
      )
    )
      valid = false;
    // The path came from this store; Formisch's erased FormSchema type retains only [string].
    else setErrors(form as BaseFormStore, { path: entry.path as [string], errors: null });
  }
  return valid;
}
