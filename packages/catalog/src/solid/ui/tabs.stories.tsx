import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const meta = { title: "Catalog/Tabs" } satisfies Meta;

export default meta;

/** Selected, resting and disabled triggers, on the page and on a card; selecting a tab slides the pill. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex flex-wrap gap-8 p-6">
      {(["page", "card"] as const).map((surface) => (
        <div class={surface === "card" ? "w-96 rounded-xl border bg-card p-4" : "w-96"}>
          <Tabs defaultValue="plan">
            <TabsList aria-label={`Response mode (${surface})`}>
              <TabsTrigger value="plan">Plan</TabsTrigger>
              <TabsTrigger value="debug">Debug</TabsTrigger>
              <TabsTrigger value="ask">Ask a question</TabsTrigger>
              <TabsTrigger value="locked" disabled>
                Locked
              </TabsTrigger>
            </TabsList>
            <TabsContent value="plan">Plan mode</TabsContent>
            <TabsContent value="debug">Debug mode</TabsContent>
            <TabsContent value="ask">Ask mode</TabsContent>
          </Tabs>
        </div>
      ))}
    </div>
  ),
};
