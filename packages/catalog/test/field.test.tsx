// @vitest-environment jsdom
import { createSignal, flush } from "solid-js";
import { expect, test } from "vitest";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSeparator,
  FieldSet,
  FieldTitle,
} from "../src/solid/ui/field";
import { mount } from "./solid-harness";

test("field parts render their slots in order with their attributes", () => {
  const rendered = mount(() => (
    <FieldSet disabled>
      <FieldLegend variant="label">Account</FieldLegend>
      <FieldGroup>
        <Field orientation="horizontal" data-invalid="true">
          <FieldContent>
            <FieldLabel for="name">Name</FieldLabel>
            <FieldTitle>Details</FieldTitle>
            <FieldDescription id="help">Help</FieldDescription>
          </FieldContent>
          <input id="name" aria-describedby="help" />
          <FieldError errors={[{ message: "Required" }]} />
        </Field>
        <FieldSeparator>Or</FieldSeparator>
      </FieldGroup>
    </FieldSet>
  ));
  try {
    const slots = [...rendered.host.querySelectorAll<HTMLElement>("[data-slot]")];
    expect(slots.map((element) => element.dataset.slot)).toEqual([
      "field-set",
      "field-legend",
      "field-group",
      "field",
      "field-content",
      "field-label",
      "field-label",
      "field-description",
      "field-error",
      "field-separator",
      "field-separator-content",
    ]);
    expect(rendered.host.querySelector("fieldset")!.disabled).toBe(true);
    expect(rendered.host.querySelector("legend")!.getAttribute("data-variant")).toBe("label");
    expect(
      rendered.host.querySelector('[data-slot="field"]')!.getAttribute("data-orientation"),
    ).toBe("horizontal");
    expect(rendered.host.querySelector('[data-slot="field"]')!.getAttribute("data-invalid")).toBe(
      "true",
    );
    expect(rendered.host.querySelector("label")!.htmlFor).toBe("name");
    expect(rendered.host.querySelector('[role="alert"]')!.textContent).toBe("Required");
    expect(
      rendered.host.querySelector('[data-slot="field-separator"]')!.getAttribute("data-content"),
    ).toBe("true");
  } finally {
    rendered.dispose();
  }
});

test("errors appear reactively, deduplicate messages and disappear when cleared", () => {
  const [errors, setErrors] = createSignal<Array<{ message?: string } | undefined>>([]);
  const rendered = mount(() => <FieldError errors={errors()} />);
  try {
    expect(rendered.host.querySelector('[role="alert"]')).toBeNull();
    setErrors([{ message: "Required" }, { message: "Required" }, { message: "Invalid" }]);
    flush();
    expect([...rendered.host.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Required",
      "Invalid",
    ]);
    setErrors([]);
    flush();
    expect(rendered.host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    rendered.dispose();
  }
});
