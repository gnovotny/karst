// The instruction option controls the composer's picker and Settings' `agent.instructionSet` row
// share: each pick-one group as a radio list whose first entry is its empty choice, then the
// ungrouped options as checkboxes. A change hands the whole new selection, sorted, to `onChange`.
//
// Example: options `assembler` and `coder` (group `approach`, empty choice "Balanced") and
// `probing`. Checking Probing with Coder chosen hands `["coder", "probing"]`; choosing Balanced
// then hands `["probing"]`.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import { Checkbox, RadioGroup, RadioGroupItem, RadioGroupItemLabel } from "@karst/catalog";

import {
  instructionSetTitle,
  withGroupChoice,
  withOptionToggled,
  type SettingsInstructionSetsV1,
} from "./settings-protocol";

// The radio value of a group's empty choice; option ids are kebab-case, so none holds a colon.
const NONE = "none:";

export function InstructionOptionsControl(props: {
  readonly sets: Pick<SettingsInstructionSetsV1, "options" | "groups">;
  readonly selection: readonly string[];
  readonly onChange: (selection: readonly string[]) => void;
  readonly disabled?: boolean;
}): JSX.Element {
  const inGroup = (group: string) => props.sets.options.filter((option) => option.group === group);
  const ungrouped = () => props.sets.options.filter((option) => option.group === undefined);
  const chosen = (group: string): string =>
    inGroup(group).find((option) => props.selection.includes(option.id))?.id ?? NONE;
  const entry = (title: string, description: string): JSX.Element => (
    <span class="min-w-0 break-words">
      <span class="block text-foreground">{title}</span>
      <span class="block text-xs text-muted-foreground">{description}</span>
    </span>
  );
  return (
    <div class="space-y-3 text-xs" data-instruction-options="">
      <For each={props.sets.groups}>
        {(group) => (
          <RadioGroup
            class="gap-1.5"
            data-instruction-group={group.id}
            aria-label={group.title}
            value={chosen(group.id)}
            disabled={props.disabled}
            onChange={(value: string) =>
              props.onChange(
                withGroupChoice(
                  props.sets,
                  props.selection,
                  group.id,
                  value === NONE ? null : value,
                ),
              )
            }
          >
            <span class="pb-1 font-medium text-muted-foreground">{group.title}</span>
            <RadioGroupItem value={NONE} class="items-start" data-instruction-option="">
              <RadioGroupItemLabel class="font-normal leading-normal">
                {entry(group.none.title, group.none.description)}
              </RadioGroupItemLabel>
            </RadioGroupItem>
            <For each={inGroup(group.id)}>
              {(option) => (
                <RadioGroupItem
                  value={option.id}
                  class="items-start"
                  data-instruction-option={option.id}
                >
                  <RadioGroupItemLabel class="font-normal leading-normal">
                    {entry(instructionSetTitle(option.id), option.description)}
                  </RadioGroupItemLabel>
                </RadioGroupItem>
              )}
            </For>
          </RadioGroup>
        )}
      </For>
      <Show when={ungrouped().length > 0}>
        <div class="space-y-1.5">
          <For each={ungrouped()}>
            {(option) => (
              <Checkbox
                data-instruction-option={option.id}
                checked={props.selection.includes(option.id)}
                disabled={props.disabled}
                onChange={() => props.onChange(withOptionToggled(props.selection, option.id))}
              >
                {entry(instructionSetTitle(option.id), option.description)}
              </Checkbox>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
