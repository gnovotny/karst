import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { InputForm, type InputFormDefinition, type InputFormNode } from "./input-form";

const meta = { title: "Catalog/InputForm" } satisfies Meta;

export default meta;

const node = (
  kind: InputFormNode["kind"],
  name: string,
  extra: Partial<InputFormNode> = {},
): InputFormNode => ({
  kind,
  parent: 0,
  name,
  required: true,
  options: [],
  optionKinds: [],
  ...extra,
});

// `{ title: string; notes?: string; priority: "low" | "high"; due: Date; count: number }`.
const DEFINITION: InputFormDefinition = {
  wrapped: false,
  nodes: [
    node("object", "", { parent: -1 }),
    node("text", "title"),
    node("text", "notes", { required: false, multiline: true }),
    node("choice", "priority", { options: ["low", "high"], optionKinds: ["string", "string"] }),
    node("date", "due"),
    node("number", "count"),
  ],
};
const STEPS = [
  { label: "Basics", fields: ["title", "notes"] },
  { label: "Plan", fields: ["priority", "due"] },
  { label: "Size", fields: ["count"] },
];

const Frame = (props: { readonly children: unknown }) => (
  <div class="w-full max-w-[420px] p-8">{props.children as never}</div>
);

/** The plain form: every field, Cancel at the start of the buttons and Submit at the end. */
export const Form: StoryObj<typeof meta> = {
  render: () => (
    <Frame>
      <InputForm
        definition={DEFINITION}
        submit={() => ({ ok: true })}
        cancel={() => {}}
        submitLabel="Create task"
      />
    </Frame>
  ),
};

/**
 * The wizard after Next: the Steps header, the step's heading and fields entering from the right,
 * focus on its first field, Back beside Next.
 */
export const Wizard: StoryObj<typeof meta> = {
  render: () => {
    setTimeout(() => {
      const title = document.querySelector<HTMLInputElement>("input");
      if (title === null) return;
      title.value = "Repot the ferns";
      title.dispatchEvent(new InputEvent("input", { bubbles: true }));
      setTimeout(() => {
        [...document.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.textContent?.trim() === "Next")
          ?.click();
      }, 50);
    }, 300);
    return (
      <Frame>
        <InputForm
          wizard
          definition={DEFINITION}
          steps={STEPS}
          submit={() => ({ ok: true })}
          cancel={() => {}}
        />
      </Frame>
    );
  },
};
