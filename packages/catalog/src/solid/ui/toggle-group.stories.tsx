import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

const meta = { title: "Catalog/ToggleGroup" } satisfies Meta;

export default meta;

/**
 * Single and multiple selection in both variants, a small outline group as Helm's settings and
 * chat's thinking level use it, and a disabled item; on the page, a card and a popover surface.
 */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-6 p-6">
      {(["page", "card", "popover"] as const).map((surface) => (
        <div
          class={
            surface === "page"
              ? "flex flex-col items-start gap-4 p-4"
              : surface === "card"
                ? "flex flex-col items-start gap-4 rounded-xl border bg-card p-4"
                : "flex flex-col items-start gap-4 rounded-xl bg-popover p-4 ring-1 ring-foreground/10"
          }
        >
          <ToggleGroup multiple={false} defaultValue="left" aria-label={`Alignment (${surface})`}>
            <ToggleGroupItem value="left">Left</ToggleGroupItem>
            <ToggleGroupItem value="center">Center</ToggleGroupItem>
            <ToggleGroupItem value="justify" disabled>
              Justify
            </ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            multiple
            defaultValue={["bold", "italic"]}
            variant="outline"
            aria-label={`Style (${surface})`}
          >
            <ToggleGroupItem value="bold">Bold</ToggleGroupItem>
            <ToggleGroupItem value="italic">Italic</ToggleGroupItem>
            <ToggleGroupItem value="underline">Underline</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            multiple={false}
            defaultValue="on"
            size="sm"
            variant="outline"
            class="flex-wrap justify-start"
            aria-label={`Setting (${surface})`}
          >
            <ToggleGroupItem value="default">Default (off)</ToggleGroupItem>
            <ToggleGroupItem value="on">On</ToggleGroupItem>
            <ToggleGroupItem value="off">Off</ToggleGroupItem>
          </ToggleGroup>
        </div>
      ))}
    </div>
  ),
};
