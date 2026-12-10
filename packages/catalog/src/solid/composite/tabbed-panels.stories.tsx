import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { TabPanel, TabbedPanels } from "./tabbed-panels";

const meta = { title: "Catalog/TabbedPanels" } satisfies Meta;

export default meta;

/** Three panels, the first selected, on the page and on a card. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div class={surface === "card" ? "w-96 rounded-xl border bg-card p-4" : "w-96"}>
          <TabbedPanels>
            <TabPanel label="Overview">
              <p class="text-sm">Overview content ({surface})</p>
            </TabPanel>
            <TabPanel label="Details">
              <p class="text-sm">Details content</p>
            </TabPanel>
            <TabPanel label="History">
              <p class="text-sm">History content</p>
            </TabPanel>
          </TabbedPanels>
        </div>
      ))}
    </div>
  ),
};
