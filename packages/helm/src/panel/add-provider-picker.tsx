// Add provider: the last row of a provider list (Studio's AI tab, the dock's Quick settings), a
// popover of the providers the list does not show yet, with a search field past
// `PROVIDER_SEARCH_FROM`. Choosing one hands it to the list, which shows its row to sign in.
import type { JSX } from "@solidjs/web";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  TextField,
  TextFieldInput,
} from "@karst/catalog";
import { createSignal, For, Show } from "solid-js";

import { PICKER_SEARCH_CLASS } from "@karst/chat/model-picker";
import type { SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import { HelmIcon } from "./helm-icons";
import { ProviderKindBadges } from "./provider-sign-in";
import { providerLabel } from "./providers-model";

type SettingsProvider = SettingsSnapshotV1["providers"][number];

/** The popover shows a search field above this many providers. */
const PROVIDER_SEARCH_FROM = 8;

/**
 * The Add provider row and its popover over `providers` (those the list does not show, in its
 * order). `onAdd` gets the chosen id; the popover closes first.
 */
export function AddProviderPicker(props: {
  readonly providers: readonly SettingsProvider[];
  readonly onAdd: (id: string) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [search, setSearch] = createSignal("", { ownedWrite: true });
  const matching = (): readonly SettingsProvider[] => {
    const query = search().trim().toLowerCase();
    return props.providers.filter((provider) =>
      `${providerLabel(provider)} ${provider.id}`.toLowerCase().includes(query),
    );
  };
  return (
    <div class="relative border-t border-border">
      <Popover
        placement="bottom-start"
        open={open()}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setSearch("");
        }}
      >
        <PopoverTrigger
          as="button"
          type="button"
          data-settings-add-provider=""
          class="flex min-h-[42px] w-full items-center gap-2 px-4 text-left text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <HelmIcon name="plus" class="size-4" />
          Add provider
        </PopoverTrigger>
        <PopoverContent
          data-helm-overlay=""
          data-settings-add-provider-picker=""
          aria-label="Add provider"
          class="w-72 overflow-hidden p-0 text-xs"
        >
          <Show when={props.providers.length > PROVIDER_SEARCH_FROM}>
            <TextField value={search()} onChange={setSearch} class="p-1.5 pb-1">
              <TextFieldInput
                aria-label="Search providers"
                placeholder="Search providers…"
                type="search"
                class={PICKER_SEARCH_CLASS}
              />
            </TextField>
          </Show>
          <div class="max-h-60 space-y-0.5 overflow-y-auto p-1.5">
            <For
              each={matching()}
              fallback={<p class="px-1.5 py-2 text-muted-foreground">No matching providers</p>}
            >
              {(provider) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-settings-add-provider-option={provider.id}
                  class="h-auto w-full justify-start whitespace-normal rounded-lg px-2 py-1.5 text-left font-normal text-foreground"
                  onClick={() => {
                    setOpen(false);
                    props.onAdd(provider.id);
                  }}
                >
                  <span class="min-w-0 break-words">
                    <span class="flex flex-wrap items-center gap-1.5">
                      <span>{providerLabel(provider)}</span>
                      <ProviderKindBadges provider={provider} />
                    </span>
                    <Show when={provider.methods.length === 0}>
                      <span class="block text-xs text-muted-foreground">Set up in Pi</span>
                    </Show>
                  </span>
                </Button>
              )}
            </For>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
