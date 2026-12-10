import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Toggle } from "./toggle";

const meta = { title: "Catalog/Toggle" } satisfies Meta;

export default meta;

const Bold = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M7 5h6a3.5 3.5 0 0 1 0 7h-6z" />
    <path d="M13 12h1a3.5 3.5 0 0 1 0 7h-7v-7" />
  </svg>
);

/** Each variant and size, off and pressed, an icon toggle and a disabled one. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      {(["default", "outline"] as const).map((variant) => (
        <div class="flex flex-wrap items-center gap-3">
          {(["sm", "default", "lg"] as const).map((size) => (
            <>
              <Toggle variant={variant} size={size}>
                {`${variant} ${size}`}
              </Toggle>
              <Toggle variant={variant} size={size} defaultPressed>
                Pressed
              </Toggle>
            </>
          ))}
          <Toggle variant={variant} aria-label="Bold">
            <Bold />
          </Toggle>
          <Toggle variant={variant} aria-label="Bold" defaultPressed>
            <Bold />
          </Toggle>
          <Toggle variant={variant} disabled>
            Disabled
          </Toggle>
          <Toggle variant={variant} disabled defaultPressed>
            Disabled on
          </Toggle>
        </div>
      ))}
    </div>
  ),
};
