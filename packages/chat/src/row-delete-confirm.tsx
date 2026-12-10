// The person's answer to a row hold: a `data_remove` or `data_update` call holding rows. While the
// call waits, its row-hold question (`QuestionCard`) shows this card with Decline beside the
// confirm button; a `confirmation-required` result with no waiting call (a terminal agent's) shows
// it without Decline. Confirm goes through `OperationConfirmContext`, as `karst confirm` does, by
// holding the button or in a second step (`HoldConfirm`); with no context the card shows the command.
// The card says what changes once: the row's sentence is its title, so the card repeats it only
// where the row has none (`title`). What it shows is `rowHoldView`'s (`row-hold-view.ts`). A
// confirmation whose reply was lost (`unknown`) keeps the card, so the person can settle it here.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { Button } from "@karst/catalog";
import { createSignal, For, Show, useContext } from "solid-js";

import { HoldConfirm } from "./hold-confirm";
import {
  declineOutcome,
  OperationConfirmContext,
  type OperationConfirmOutcome,
} from "./operation-confirmation";
import {
  rowCount,
  type RowHoldValue,
  type RowHoldView,
  type RowRemoveHoldView,
  type RowUpdateHoldView,
} from "./row-hold-view";

/** What a confirm's reply says: never shown as done unless the reply says so. */
function outcomeText(outcome: OperationConfirmOutcome, view: RowHoldView): string {
  if (outcome.kind === "saved")
    return `${view.scope === "row-remove" ? "Deleted" : "Changed"} ${rowCount(view.rows.length)}.`;
  return outcome.message;
}

/** One value, a shortened one marked with its stored size. */
function Value(props: { readonly value: RowHoldValue }): JSX.Element {
  return (
    <span data-cut={props.value.cutBytes === null ? undefined : String(props.value.cutBytes)}>
      {props.value.text}
      <Show when={props.value.cutBytes}>
        {(bytes) => (
          <span class="text-muted-foreground">{` (shortened; ${String(bytes())} bytes)`}</span>
        )}
      </Show>
    </span>
  );
}

/** The rows a remove deletes: their cells under the fields' labels. */
function RemoveBody(props: { readonly view: RowRemoveHoldView }): JSX.Element {
  return (
    <div class="max-h-64 overflow-auto">
      <table class="w-full text-xs" data-helm-row-hold-table="">
        <thead>
          <tr>
            <For each={props.view.columns}>
              {(column) => (
                <th class="pr-2 text-left font-medium text-muted-foreground">{column.label}</th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={props.view.rows}>
            {(row) => (
              <tr data-helm-row-hold-row={row.id}>
                <For each={row.cells}>
                  {(cell) => (
                    <td class="pr-2 align-top break-words">
                      <Value value={cell} />
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

/** The rows an update changes: each row's label, and per field its old value then the new one. */
function UpdateBody(props: { readonly view: RowUpdateHoldView }): JSX.Element {
  return (
    <ul class="m-0 max-h-64 list-none space-y-1.5 overflow-auto p-0">
      <For each={props.view.rows}>
        {(row) => (
          <li data-helm-row-hold-row={row.id}>
            <p class="text-sm font-medium break-words">{row.label}</p>
            <For each={row.changes}>
              {(change) => (
                <p class="text-xs break-words" data-helm-row-hold-change={change.field}>
                  <span class="text-muted-foreground">{change.label}</span>{" "}
                  <Value value={change.before} /> {"→"}{" "}
                  <span data-helm-row-hold-after="">{change.after}</span>
                </p>
              )}
            </For>
          </li>
        )}
      </For>
    </ul>
  );
}

/**
 * The person answers a row hold: the rows, one muted line on what undo cannot bring back, then
 * Decline (while a call waits) and the held Delete or Change button. Only a delete is styled as
 * destructive. A click on a hold already settled shows the outcome the owner returns.
 */
export function RowDeleteConfirm(props: {
  readonly view: RowHoldView;
  /** Says the title, for a host whose row does not (a compact transcript's line). */
  readonly title?: boolean;
  /** Declines the hold its call waits on; absent when no call waits. */
  readonly decline?: () => Promise<void>;
}): JSX.Element {
  const confirm = useContext(OperationConfirmContext);
  const removal = (): RowRemoveHoldView | undefined =>
    props.view.scope === "row-remove" ? props.view : undefined;
  const update = (): RowUpdateHoldView | undefined =>
    props.view.scope === "row-update" ? props.view : undefined;
  const [busy, setBusy] = createSignal<"confirm" | "decline" | null>(null);
  const [outcome, setOutcome] = createSignal<OperationConfirmOutcome | null>(null);
  const submit = async (): Promise<void> => {
    const send = confirm();
    if (send === null) return;
    setBusy("confirm");
    try {
      setOutcome(await send(props.view.operationId, {}));
    } finally {
      setBusy(null);
    }
  };
  const decline = async (): Promise<void> => {
    const send = props.decline;
    if (send === undefined) return;
    setBusy("decline");
    setOutcome(null);
    try {
      setOutcome(await declineOutcome(send));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div
      data-helm-row-hold={props.view.operationId}
      data-scope={props.view.scope}
      class="mt-2 space-y-2 text-foreground"
    >
      <Show when={props.title === true}>
        <p class="text-sm font-medium">{props.view.title}</p>
      </Show>
      <Show when={removal()}>{(view) => <RemoveBody view={view()} />}</Show>
      <Show when={update()}>{(view) => <UpdateBody view={view()} />}</Show>
      <p class="text-xs text-muted-foreground">{props.view.note}</p>
      <Show
        when={confirm() !== null}
        fallback={
          <p class="text-xs text-muted-foreground">
            Run karst confirm {props.view.operationId} to confirm.
          </p>
        }
      >
        <div class="flex flex-wrap items-start gap-2">
          <Show when={props.decline !== undefined}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-helm-action="decline-row-hold"
              disabled={busy() !== null || outcome()?.kind === "saved"}
              loading={busy() === "decline"}
              onClick={() => {
                void decline();
              }}
            >
              Decline
            </Button>
          </Show>
          <HoldConfirm
            label={props.view.action}
            variant={props.view.scope === "row-remove" ? "destructive" : "default"}
            action="confirm-row-hold"
            quietHint
            disabled={busy() === "decline" || outcome()?.kind === "saved"}
            loading={busy() === "confirm"}
            onConfirm={() => {
              void submit();
            }}
          />
        </div>
      </Show>
      <Show when={outcome()}>
        {(settled) => (
          <p class="text-xs" data-helm-row-hold-outcome={settled().kind}>
            {outcomeText(settled(), props.view)}
          </p>
        )}
      </Show>
    </div>
  );
}
