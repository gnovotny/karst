import { Dynamic } from "@solidjs/web"
import type { Component } from "solid-js"
import { For, Show } from "solid-js"

import { Button, Tooltip, TooltipContent, TooltipTrigger, cn } from "karst/catalog"

interface NavProps {
  isCollapsed: boolean
  links: {
    title: string
    label?: string
    icon: Component
    variant: "default" | "ghost"
  }[]
}

export function Nav(props: NavProps) {
  return (
    <div
      data-collapsed={props.isCollapsed ? "true" : "false"}
      class="group flex flex-col gap-4 py-2 data-[collapsed=true]:py-2"
    >
      <nav class="grid gap-1 px-2 group-[[data-collapsed=true]]:justify-center group-[[data-collapsed=true]]:px-2">
        <For each={props.links}>
          {(item) => (
            <Show
              when={props.isCollapsed}
              fallback={
                <Button
                  variant={item.variant}
                  size="sm"
                  class={cn(
                    "text-sm",
                    item.variant === "default" &&
                      "dark:bg-muted dark:text-foreground dark:hover:bg-muted dark:hover:text-foreground",
                    "justify-start"
                  )}
                >
                  <div class="mr-2">
                    <Dynamic component={item.icon} />
                  </div>
                  {item.title}
                  <Show when={item.label}>
                    <span
                      class={cn(
                        "ml-auto",
                        item.variant === "default" && "text-background dark:text-foreground"
                      )}
                    >
                      {item.label}
                    </span>
                  </Show>
                </Button>
              }
            >
              <Tooltip openDelay={0} closeDelay={0} placement="right">
                <TooltipTrigger
                  as={Button}
                  variant={item.variant}
                  size="icon"
                  class={cn(
                    "size-9",
                    item.variant === "default" &&
                      "dark:bg-muted dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground"
                  )}
                >
                  <Dynamic component={item.icon} />
                  <span class="sr-only">{item.title}</span>
                </TooltipTrigger>
                <TooltipContent class="flex items-center gap-4">
                  {item.title}
                  <Show when={item.label}>
                    <span class="ml-auto text-muted-foreground">{item.label}</span>
                  </Show>
                </TooltipContent>
              </Tooltip>
            </Show>
          )}
        </For>
      </nav>
    </div>
  )
}
