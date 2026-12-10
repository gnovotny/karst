import type { JSX } from "@solidjs/web"
import { Dynamic } from "@solidjs/web"
import { For, Show } from "solid-js"

import {
  Badge,
  Button,
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator
} from "karst/catalog"

import { Check, CirclePlus } from "@lucide/solid"
import type { FacetKey, TaskTableState } from "./table-state"
import type { TaskIconProps } from "./task-icons"

type TableFacetedFilterProps = {
  table: TaskTableState
  column: FacetKey
  title?: string
  options: {
    label: string
    value: string
  }[]
  // Renders the icon for an option's value.
  icon: (props: TaskIconProps) => JSX.Element
}

export function TableFacetedFilter(props: TableFacetedFilterProps) {
  const selectedValues = () => props.table.filter(props.column)

  return (
    <Popover placement="bottom-start">
      <PopoverTrigger as={Button} variant="outline" size="sm" class="h-8 border-dashed">
        <CirclePlus />
        {props.title}
        <Show when={selectedValues().length > 0}>
          <Separator orientation="vertical" class="mx-2 h-4" />
          <Badge variant="secondary" class="rounded-sm px-1 lg:hidden">
            {selectedValues().length}
          </Badge>
          <div class="hidden space-x-1 lg:flex">
            <Show
              when={selectedValues().length < 3}
              fallback={
                <Badge variant="secondary" class="rounded-sm px-1">
                  {selectedValues().length} selected
                </Badge>
              }
            >
              <For each={selectedValues()}>
                {(option) => (
                  <Badge variant="secondary" class="rounded-sm px-1">
                    {option}
                  </Badge>
                )}
              </For>
            </Show>
          </div>
        </Show>
      </PopoverTrigger>
      <PopoverContent class="w-[200px] p-0">
        <Command>
          <CommandInput placeholder={props.title} />
          <CommandList>
            <CommandEmpty>No results found.</CommandEmpty>
            <CommandGroup>
              <For each={props.options}>
                {(option) => {
                  const isSelected = () => selectedValues().includes(option.value)
                  const count = () => props.table.count(props.column, option.value)
                  return (
                    <CommandItem
                      onSelect={() => {
                        props.table.setFilter(
                          props.column,
                          isSelected()
                            ? selectedValues().filter((item) => item !== option.value)
                            : [...selectedValues(), option.value]
                        )
                      }}
                    >
                      <div
                        class={cn(
                          "mr-2 flex size-4 items-center justify-center rounded-sm border border-primary",
                          isSelected()
                            ? "bg-primary text-primary-foreground"
                            : "opacity-50 [&_svg]:invisible"
                        )}
                      >
                        <Check class="size-4" />
                      </div>
                      <Dynamic
                        component={props.icon}
                        value={option.value}
                        class="mr-2 size-4 text-muted-foreground"
                      />
                      <span>{option.label}</span>
                      <Show when={count() > 0}>
                        <span class="ml-auto flex size-4 items-center justify-center font-mono text-xs">
                          {count()}
                        </span>
                      </Show>
                    </CommandItem>
                  )
                }}
              </For>
            </CommandGroup>
            <Show when={selectedValues().length > 0}>
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    onSelect={() => props.table.setFilter(props.column, [])}
                    class="justify-center text-center"
                  >
                    Clear filters
                  </CommandItem>
                </CommandGroup>
              </>
            </Show>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
