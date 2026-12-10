import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Badge } from "./badge";

const VARIANTS = ["default", "secondary", "outline", "success", "warning", "error"] as const;
const HUES = ["blue", "green", "amber", "purple", "teal", "orange", "pink", "red", "gray"] as const;

const meta = { title: "Catalog/Badge", component: Badge } satisfies Meta<typeof Badge>;

export default meta;

/** Every variant and tag hue, square and round, on the page and on a card. */
export const Swatches: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex flex-col gap-3 rounded-xl border bg-card p-4"
              : "flex flex-col gap-3"
          }
        >
          <div class="flex flex-wrap items-center gap-2">
            {VARIANTS.map((variant) => (
              <Badge variant={variant}>{variant}</Badge>
            ))}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            {VARIANTS.map((variant) => (
              <Badge variant={variant} round>
                {variant}
              </Badge>
            ))}
          </div>
          <div class="flex flex-wrap items-center gap-2">
            {HUES.map((color) => (
              <Badge color={color}>{color}</Badge>
            ))}
          </div>
        </div>
      ))}
      <div class="flex w-48 items-center gap-2">
        <Badge variant="secondary">A long category name that keeps to one line</Badge>
      </div>
    </div>
  ),
};
