import { InputForm } from "karst/catalog";
import { hole } from "karst/templates";

/** Collects a typed answer with host submit and Cancel. Nullable string/number/Date fields submit null when empty; literal-union arrays use checkboxes. Use multiline/dateTime answer paths to select textareas and local date/time inputs. */
export function Wizard(props: {
  submit(
    value: unknown,
  ): Promise<
    | { ok: true }
    | { ok: false; issues: readonly { path: readonly (string | number)[]; expected: string }[] }
  >;
  cancel(): void;
}) {
  const result = hole<string>("result", {
    doc: 'The TypeScript answer type, inline or a project-root import type such as import("src/refund").RefundAnswer; pass the same result to await_program.',
  });
  const definition = hole<{
    readonly wrapped: boolean;
    readonly nodes: readonly {
      readonly kind:
        | "object"
        | "array"
        | "text"
        | "number"
        | "boolean"
        | "date"
        | "choice"
        | "multi-choice"
        | "constant";
      readonly parent: number;
      readonly name: string;
      readonly required: boolean;
      readonly nullable?: boolean;
      readonly multiline?: boolean;
      readonly withTime?: boolean;
      readonly options: readonly string[];
      readonly optionKinds: readonly string[];
    }[];
  }>("definition", {
    of: "result",
    from: "input-form",
    doc: "Generated from result by the fill owner; never supply this manually.",
  });
  const multiline = hole<readonly string[]>("multiline", {
    required: false,
    doc: "String answer paths to render as textareas, for example note or address.details.",
  });
  const dateTime = hole<readonly string[]>("dateTime", {
    required: false,
    doc: "Date answer paths requiring a day and time; submits the local browser instant. Missing time is invalid even for nullable or optional fields.",
  });
  return (
    <InputForm
      definition={definition}
      labels={hole<readonly { readonly path: string; readonly label: string }[]>("labels", {
        required: false,
        doc: "Optional labels by answer path, for example amount or address.city.",
      })}
      submit={(value) => props.submit(value)}
      cancel={() => props.cancel()}
      wizard={true}
      steps={hole<readonly { readonly label: string; readonly fields: readonly string[] }[]>(
        "steps",
        {
          of: "result",
          from: "input-form-steps",
          required: false,
          doc: "Ordered groups partitioning the result's root fields. Defaults to one step per field.",
        },
      )}
    />
  );
}
