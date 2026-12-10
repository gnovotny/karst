import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Button } from "./button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card";
import { Separator } from "./separator";

const meta = { title: "Catalog/Card", component: Card } satisfies Meta<typeof Card>;

export default meta;

/** The card surface (14 px radius, border, no shadow) with the catalog's regions. */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="grid max-w-3xl grid-cols-1 gap-4 p-8 sm:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Overview</CardTitle>
          <CardDescription>Orders placed in the last 30 days.</CardDescription>
        </CardHeader>
        <CardContent class="text-sm">128 orders, 4 awaiting shipment.</CardContent>
        <CardFooter class="gap-2">
          <Button variant="secondary" size="sm">
            Export
          </Button>
          <Button size="sm">View orders</Button>
        </CardFooter>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Team</CardTitle>
          <CardDescription>8 members, 5 online.</CardDescription>
        </CardHeader>
        <CardContent class="grid gap-3 text-sm">
          <span>Design review moves to Thursday.</span>
          <Separator />
          <span class="text-xs text-muted-foreground">Updated 2 minutes ago</span>
        </CardContent>
      </Card>
    </div>
  ),
};
