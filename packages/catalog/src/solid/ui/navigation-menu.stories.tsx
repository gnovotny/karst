import type { Meta, StoryObj } from "storybook-solidjs-vite";

import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuDescription,
  NavigationMenuIcon,
  NavigationMenuItem,
  NavigationMenuLabel,
  NavigationMenuLink,
  NavigationMenuTrigger,
} from "./navigation-menu";

const meta = {
  title: "Catalog/Navigation Menu",
  component: NavigationMenu,
} satisfies Meta<typeof NavigationMenu>;

export default meta;

/**
 * Two triggers with menu panels. Open one, then move to the other: the panel stays and its content
 * cross-fades while the panel takes the new size.
 */
export const Default: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex justify-center p-8 pb-72">
      <NavigationMenu>
        <NavigationMenuItem>
          <NavigationMenuTrigger>
            Products
            <NavigationMenuIcon />
          </NavigationMenuTrigger>
          <NavigationMenuContent class="grid w-80 gap-0.5">
            <NavigationMenuLink href="#analytics">
              <NavigationMenuLabel>Analytics</NavigationMenuLabel>
              <NavigationMenuDescription>
                Traffic and conversion over time.
              </NavigationMenuDescription>
            </NavigationMenuLink>
            <NavigationMenuLink href="#billing">
              <NavigationMenuLabel>Billing</NavigationMenuLabel>
              <NavigationMenuDescription>
                Invoices, plans and payment methods.
              </NavigationMenuDescription>
            </NavigationMenuLink>
            <NavigationMenuLink href="#reports" disabled>
              <NavigationMenuLabel>Reports</NavigationMenuLabel>
              <NavigationMenuDescription>Available on the team plan.</NavigationMenuDescription>
            </NavigationMenuLink>
          </NavigationMenuContent>
        </NavigationMenuItem>
        <NavigationMenuItem>
          <NavigationMenuTrigger>
            Resources
            <NavigationMenuIcon />
          </NavigationMenuTrigger>
          <NavigationMenuContent class="grid w-56 gap-0.5">
            <NavigationMenuLink href="#docs">Documentation</NavigationMenuLink>
            <NavigationMenuLink href="#changelog">Changelog</NavigationMenuLink>
          </NavigationMenuContent>
        </NavigationMenuItem>
      </NavigationMenu>
    </div>
  ),
};
