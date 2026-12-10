// The Karst keys block: a field for a pasted Karst key with Add key beside it (under it below
// 640 px), the refusal under them, then the saved keys, each with its label, balance and Remove. The setup's Karst tab shows it, and so
// does the Karst row (`KarstProviderRow`) that leads the AI tab's and Quick settings' provider
// lists, each over its own `createKarstTab` (`karst-tab.ts`).
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.
import type { JSX } from "@solidjs/web";
import {
  Button,
  TextField,
  TextFieldErrorMessage,
  TextFieldInput,
  TextFieldLabel,
} from "@karst/catalog";
import { createUniqueId, For, Show, untrack } from "solid-js";

import type { SettingsSnapshotV1 } from "@karst/chat/settings-protocol";
import { karstBalanceText, karstKeysSummary } from "../karst-keys";
import type { KarstTab } from "./karst-tab";
import { ProviderKindBadges } from "./provider-sign-in";
import { CardRow } from "./settings-layout";

export function KarstKeysView(props: {
  readonly karst: KarstTab;
  /** Adds a pasted key; a saved add clears the field (`KarstTab.draft`). */
  readonly onAdd: (key: string) => Promise<boolean>;
  readonly onRemove: (keyId: string) => Promise<void> | void;
}): JSX.Element {
  const karst = untrack(() => props.karst);
  const fieldId = createUniqueId();
  const submit = (event: SubmitEvent): void => {
    event.preventDefault();
    const key = karst.draft();
    if (key.trim() === "") return;
    void props.onAdd(key);
  };
  return (
    <div class="space-y-3">
      <form onSubmit={submit}>
        <TextField
          value={karst.draft()}
          onChange={karst.setDraft}
          validationState={karst.refusal() === null ? "valid" : "invalid"}
          class="gap-1.5"
        >
          <TextFieldLabel for={fieldId}>Add a new key</TextFieldLabel>
          <div class="flex flex-col gap-2 sm:flex-row">
            <TextFieldInput
              id={fieldId}
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              placeholder="Paste the key"
              class="min-w-0 flex-1 font-mono text-xs placeholder:font-sans placeholder:text-sm"
            />
            <Button
              type="submit"
              class="shrink-0 self-end sm:self-auto"
              loading={karst.busy()}
              disabled={karst.busy()}
            >
              Add key
            </Button>
          </div>
          <TextFieldErrorMessage role="alert" data-karst-key-refusal={karst.refusal()?.reason}>
            {karst.refusal()?.text}
          </TextFieldErrorMessage>
        </TextField>
      </form>
      <Show when={(karst.keys()?.length ?? 0) > 0}>
        <ul
          class="divide-y divide-border rounded-lg border border-border bg-card"
          data-karst-keys=""
        >
          <For each={karst.keys() ?? []}>
            {(row) => (
              <li class="flex items-center gap-2 px-3 py-2 text-sm">
                <div class="min-w-0 flex-1">
                  <p class="truncate font-mono text-xs">{row.label}</p>
                  <p class="text-xs text-muted-foreground">
                    {row.active
                      ? `${karstBalanceText(row.remaining, row.refused)} · In use`
                      : karstBalanceText(row.remaining, row.refused)}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={karst.busy()}
                  onClick={() => void props.onRemove(row.id)}
                >
                  Remove
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

/**
 * A provider list's first row, Karst: its name and kind badges (the snapshot's `karst` entry), its
 * keys' count and total (`karstKeysSummary`) or why they could not be read, and Add key or Manage,
 * which opens the Karst keys block under the row; Close folds it.
 */
export function KarstProviderRow(props: {
  readonly karst: KarstTab;
  /** The snapshot's `karst` provider, for its kind badges; none before the first read. */
  readonly provider: SettingsSnapshotV1["providers"][number] | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAdd: (key: string) => Promise<boolean>;
  readonly onRemove: (keyId: string) => Promise<void>;
}): JSX.Element {
  return (
    <CardRow
      size="compact"
      titleWidth="fit"
      data-settings-provider="karst"
      title={
        <span class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span>Karst</span>
          <Show when={props.provider}>
            {(provider) => <ProviderKindBadges provider={provider()} />}
          </Show>
        </span>
      }
      description={karstKeysSummary(props.karst.keys()) ?? props.karst.refusal()?.text ?? undefined}
      below={
        props.open ? (
          <KarstKeysView karst={props.karst} onAdd={props.onAdd} onRemove={props.onRemove} />
        ) : undefined
      }
    >
      <Button
        type="button"
        size="sm"
        variant={props.open ? "ghost" : "secondary"}
        aria-expanded={props.open ? "true" : "false"}
        data-karst-keys-toggle=""
        onClick={() => props.onOpenChange(!props.open)}
      >
        {props.open ? "Close" : (props.karst.keys()?.length ?? 0) > 0 ? "Manage" : "Add key"}
      </Button>
    </CardRow>
  );
}
