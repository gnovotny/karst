import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  OTPField,
  OTPFieldGroup,
  OTPFieldInput,
  OTPFieldSeparator,
  OTPFieldSlot,
} from "./otp-field";

const meta = { title: "Catalog/OTPField" } satisfies Meta;

export default meta;

const Slots = (props: { from: number; count: number }) => (
  <OTPFieldGroup>
    {Array.from({ length: props.count }, (_, index) => (
      <OTPFieldSlot index={props.from + index} />
    ))}
  </OTPFieldGroup>
);

/** Empty, partly filled (two groups with a separator) and disabled; focus the first to see the active slot. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-col gap-6 p-6">
      <OTPField maxLength={6}>
        <OTPFieldInput aria-label="Verification code" />
        <Slots from={0} count={6} />
      </OTPField>
      <OTPField maxLength={6} defaultValue="123">
        <OTPFieldInput aria-label="Partial code" />
        <Slots from={0} count={3} />
        <OTPFieldSeparator />
        <Slots from={3} count={3} />
      </OTPField>
      <OTPField maxLength={4} defaultValue="42" disabled>
        <OTPFieldInput aria-label="Locked code" />
        <Slots from={0} count={4} />
      </OTPField>
    </div>
  ),
};
