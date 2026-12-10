// VENDORED (formisch): open-circle/formisch @formisch/solid@1.3.0 @ b294051f719ed8e31b42e267f53e2c40583e1dd3, MIT (see vendor/formisch/LICENSE.md)
import { type FormSchema, INTERNAL, type SubmitEventHandler } from "../../../core/index";
import { handleSubmit } from "../../../methods/index";
import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import type { FormStore } from "../../types/index";

/**
 * Form component props type.
 */
export type FormProps<TSchema extends FormSchema = FormSchema> = Omit<
  JSX.FormHTMLAttributes<HTMLFormElement>,
  "onSubmit" | "novalidate" | "noValidate"
> & {
  /**
   * The form store instance.
   */
  readonly of: FormStore<TSchema>;
  /**
   * The child elements to render within the form.
   */
  readonly children: JSX.Element;
  /**
   * The submit handler called when the form is submitted and validation succeeds.
   */
  readonly onSubmit: SubmitEventHandler<TSchema>;
};

/**
 * Form component that manages form submission and applies internal state.
 * Wraps a native form element and calls the provided handler with the validated
 * form output and the submit event.
 *
 * @param props The form component props.
 *
 * @returns A native form element.
 */
export function Form<TSchema extends FormSchema>(props: FormProps<TSchema>): JSX.Element;

// @__NO_SIDE_EFFECTS__
export function Form(props: FormProps): JSX.Element {
  // Omit props that are handled by this component
  const other = omit(props, "of", "onSubmit");

  return (
    <form
      {...other}
      novalidate
      ref={(element) => {
        props.of[INTERNAL].element = element;
      }}
      onSubmit={(event) => handleSubmit(props.of, props.onSubmit)(event)}
    />
  );
}
