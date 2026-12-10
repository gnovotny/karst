import type { ComponentProps } from "@solidjs/web"
import { omit } from "solid-js"

import { cn } from "karst/catalog"

export function MainNav(props: ComponentProps<"nav">) {
  const rest = omit(props, "class")
  return (
    <nav class={cn("flex items-center space-x-4 lg:space-x-6", props.class)} {...rest}>
      <a
        href="/dashboard"
        class="text-sm font-medium transition-colors hover:text-primary"
      >
        Overview
      </a>
      <a
        href="/dashboard"
        class="text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
      >
        Customers
      </a>
      <a
        href="/dashboard"
        class="text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
      >
        Products
      </a>
      <a
        href="/dashboard"
        class="text-sm font-medium text-muted-foreground transition-colors hover:text-primary"
      >
        Settings
      </a>
    </nav>
  )
}
