import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { BarList } from "./bar-list";

const meta = { title: "Catalog/BarList" } satisfies Meta;

export default meta;

/** Top pages by visits, one linked row, and an empty value. */
export const TopPages: StoryObj<typeof meta> = {
  render: () => (
    <div class="max-w-md p-6">
      <BarList
        data={[
          { name: "/pricing", value: 1840 },
          { name: "/", value: 4630 },
          { name: "Documentation", value: 2210, href: "https://example.com/docs" },
          { name: "/blog/launch-week", value: 920 },
          { name: "/careers", value: 0 },
        ]}
        valueFormatter={(value) => value.toLocaleString("en-US")}
      />
    </div>
  ),
};
