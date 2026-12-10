import { createSignal, For, onCleanup, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { ConfirmedRecordAction } from "./record-actions";
import type { ProjectRow } from "./schema";

export type RecordCollectionProps = {
  readonly rows: readonly ProjectRow[];
  readonly rowKey: (row: ProjectRow) => string;
  readonly columns: readonly {
    readonly heading: string;
    readonly cell: (row: ProjectRow) => JSX.Element;
  }[];
  readonly presentation: "table" | "cards";
  readonly toolbar?: JSX.Element;
  readonly recordAction?: ConfirmedRecordAction;
  readonly captureRefresh: () => () => Promise<void>;
};

export const recordCollectionContract = {
  revision: 1,
  component: "RecordCollection",
  rows: "rows",
  rowKey: "rowKey",
  presentation: { prop: "presentation", values: ["table", "cards"] },
  recordAction: { prop: "recordAction", type: "ConfirmedRecordAction", confirmation: "required" },
  refresh: { prop: "captureRefresh", capture: "on-confirmation-open" },
} as const;

type Confirmation = {
  readonly rowKey: string;
  readonly actionLabel: string;
  readonly recordLabel: string;
  readonly invoke: () => Promise<void>;
  readonly refresh: () => Promise<void>;
  readonly phase: "confirm" | "pending" | "mutation-error" | "refresh-error";
  readonly error?: string;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function RecordCollection(props: RecordCollectionProps): JSX.Element {
  const [confirmation, setConfirmation] = createSignal<Confirmation>();
  let disposed = false;
  onCleanup(() => { disposed = true; });

  function open(row: ProjectRow): void {
    if (confirmation() !== undefined || props.recordAction === undefined) return;
    const action = props.recordAction;
    const captured = action.capture(row);
    const rowKey = props.rowKey(row);
    const refresh = props.captureRefresh();
    setConfirmation({
      rowKey,
      actionLabel: action.label,
      recordLabel: captured.recordLabel,
      invoke: captured.invoke,
      refresh,
      phase: "confirm",
    });
  }

  function cancel(): void {
    if (confirmation()?.phase !== "pending") setConfirmation(undefined);
  }

  async function confirm(): Promise<void> {
    const captured = confirmation();
    if (captured?.phase !== "confirm") return;
    setConfirmation({ ...captured, phase: "pending" });
    try {
      await captured.invoke();
    } catch (error) {
      if (!disposed) setConfirmation({ ...captured, phase: "mutation-error", error: errorText(error) });
      return;
    }
    try {
      await captured.refresh();
      if (!disposed) setConfirmation(undefined);
    } catch (error) {
      if (!disposed) setConfirmation({ ...captured, phase: "refresh-error", error: errorText(error) });
    }
  }

  async function retryRefresh(): Promise<void> {
    const captured = confirmation();
    if (captured?.phase !== "refresh-error") return;
    setConfirmation({ ...captured, phase: "pending" });
    try {
      await captured.refresh();
      if (!disposed) setConfirmation(undefined);
    } catch (error) {
      if (!disposed) setConfirmation({ ...captured, phase: "refresh-error", error: errorText(error) });
    }
  }

  return <section class="record-collection">
    <Show when={props.toolbar}><div class="record-collection-toolbar">{props.toolbar}</div></Show>
    <Show when={props.presentation === "table"} fallback={
      <div class="record-cards">
        <For each={props.rows} keyed={row => props.rowKey(row)}>{row =>
          <article class="record-card" data-row-key={props.rowKey(row())}>
            <For each={props.columns}>{column =>
              <div><strong>{column.heading}</strong> {column.cell(row())}</div>
            }</For>
            <Show when={props.recordAction}><button class="record-card-action" type="button" onClick={() => open(row())}>{props.recordAction?.label}</button></Show>
          </article>
        }</For>
      </div>
    }>
      <table>
        <thead><tr>
          <For each={props.columns}>{column => <th scope="col">{column.heading}</th>}</For>
          <Show when={props.recordAction}><th scope="col">Action</th></Show>
        </tr></thead>
        <tbody>
          <For each={props.rows} keyed={row => props.rowKey(row)}>{row => <tr data-row-key={props.rowKey(row())}>
            <For each={props.columns}>{column => <td>{column.cell(row())}</td>}</For>
            <Show when={props.recordAction}><td><button class="record-table-action" type="button" onClick={() => open(row())}>{props.recordAction?.label}</button></td></Show>
          </tr>}</For>
        </tbody>
      </table>
    </Show>
    <Show when={confirmation()}>{captured => <div role="dialog" aria-label="Confirm record action" data-row-key={captured().rowKey}>
      <p>Confirm {captured().actionLabel} for {captured().recordLabel}?</p>
      <Show when={captured().phase === "pending"}><p role="status">Action pending</p></Show>
      <Show when={captured().phase === "mutation-error"}><p role="alert">Action failed: {captured().error}</p></Show>
      <Show when={captured().phase === "refresh-error"}><p role="alert">Action completed; refresh failed: {captured().error}</p></Show>
      <Show when={captured().phase === "confirm"}><button type="button" onClick={confirm}>Confirm</button></Show>
      <Show when={captured().phase === "refresh-error"}><button type="button" onClick={retryRefresh}>Retry refresh</button></Show>
      <Show when={captured().phase !== "pending"}><button type="button" onClick={cancel}>Cancel</button></Show>
    </div>}</Show>
  </section>;
}
