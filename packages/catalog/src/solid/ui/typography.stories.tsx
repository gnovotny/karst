import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Heading, Text } from "./typography";

const VARIANTS = ["body", "lead", "small", "caption"] as const;
const TONES = ["default", "muted", "error", "success", "warning"] as const;
const LEVELS = [1, 2, 3, 4] as const;
const ELEMENTS = ["p", "span", "div", "label", "small", "strong"] as const;

const meta = { title: "Catalog/Typography" } satisfies Meta;

export default meta;

/** `Text` in every variant, each in the default and muted tones. */
export const TextVariants: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      {VARIANTS.map((variant) =>
        (["default", "muted"] as const).map((tone) => (
          <Text variant={variant} tone={tone}>
            {variant} {tone}: Orders ship within two business days of payment.
          </Text>
        )),
      )}
    </div>
  ),
};

/** Every tone at the body and small sizes, on the page and on a card. */
export const TextTones: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex flex-col gap-2 rounded-xl border bg-card p-4"
              : "flex flex-col gap-2"
          }
        >
          {TONES.map((tone) => (
            <div class="flex items-baseline gap-4">
              <Text tone={tone}>
                {tone} on the {surface}: Payment received.
              </Text>
              <Text variant="small" tone={tone}>
                small {tone}
              </Text>
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
};

/** `as` renders each element with the same classes; inline elements share one line. */
export const TextElements: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-3 p-6">
      {ELEMENTS.map((as) => (
        <Text as={as} variant="small">
          as="{as}": the {as} element
        </Text>
      ))}
      <Text>
        A paragraph with{" "}
        <Text as="strong" tone="warning">
          a strong warning
        </Text>{" "}
        and{" "}
        <Text as="span" variant="small" tone="muted">
          a small muted span
        </Text>{" "}
        inside it.
      </Text>
    </div>
  ),
};

/** `truncate` cuts one line with an ellipsis inside a narrow flex row; without it the text wraps. */
export const Truncate: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex w-80 flex-col gap-4 p-6">
      <div class="flex items-center gap-2 rounded-xl border bg-card p-3">
        <Heading level={4} truncate>
          Quarterly orders for the northern warehouse region
        </Heading>
        <Text as="span" variant="small" tone="muted" class="shrink-0">
          12 open
        </Text>
      </div>
      <div class="flex items-center gap-2 rounded-xl border bg-card p-3">
        <Text truncate>Invoice 2026-0042 for Northwind Traders, due on receipt</Text>
      </div>
      <div class="flex items-center gap-2 rounded-xl border bg-card p-3">
        <Text>Invoice 2026-0042 for Northwind Traders, due on receipt</Text>
      </div>
    </div>
  ),
};

/** `Heading` at every level. */
export const HeadingLevels: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-4 p-6">
      {LEVELS.map((level) => (
        <Heading level={level}>Level {level}: Quarterly orders</Heading>
      ))}
    </div>
  ),
};
