import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Checkbox } from "./checkbox";
import { Label } from "./label";
import { RadioGroup, RadioGroupItem, RadioGroupItemLabel } from "./radio-group";
import { SwitchControl, SwitchLabel, SwitchRoot, SwitchThumb } from "./switch";

const meta = { title: "Catalog/ChoiceControls" } satisfies Meta;

export default meta;

/** Switch off, on and disabled; Checkbox unchecked, checked and disabled; a RadioGroup. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div
          class={
            surface === "card"
              ? "flex w-64 flex-col gap-4 rounded-xl border bg-card p-4"
              : "flex w-64 flex-col gap-4"
          }
        >
          <SwitchRoot class="flex items-center gap-2">
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
            <SwitchLabel>Sync ({surface})</SwitchLabel>
          </SwitchRoot>
          <SwitchRoot class="flex items-center gap-2" defaultChecked>
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
            <SwitchLabel>Notifications</SwitchLabel>
          </SwitchRoot>
          <SwitchRoot class="flex items-center gap-2" disabled>
            <SwitchControl>
              <SwitchThumb />
            </SwitchControl>
            <SwitchLabel>Locked</SwitchLabel>
          </SwitchRoot>
          {([false, true] as const).map((checked) => (
            <Label class="flex items-center gap-2">
              <Checkbox defaultChecked={checked} />
              {checked ? "Newsletter" : "Terms"}
            </Label>
          ))}
          <Label class="flex items-center gap-2">
            <Checkbox disabled />
            Locked option
          </Label>
          <RadioGroup defaultValue="weekly" aria-label="Digest" class="flex flex-col gap-2">
            {["daily", "weekly", "never"].map((value) => (
              <RadioGroupItem value={value} disabled={value === "never"}>
                <RadioGroupItemLabel>{value}</RadioGroupItemLabel>
              </RadioGroupItem>
            ))}
          </RadioGroup>
        </div>
      ))}
    </div>
  ),
};
