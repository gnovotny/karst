import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";

import { cn } from "../lib/utils";
import { readableLabel } from "../../readable-label";
import { EmptyState } from "./empty-state";
import { RecordFieldValue, type RecordColors, type RecordDecimals } from "./record-value";

type DetailListField<T extends object> = {
  readonly key: keyof T & string;
  readonly label: string;
};

type DetailListProps<T extends object> = {
  readonly record: T | null | undefined;
  /**
   * Ordered fields to display. Defaults to every record key except `id` and reserved `_` keys (a
   * `labels: true` read's `_labels` and `_label`), each with its readable label.
   */
  readonly fields?: readonly DetailListField<T>[];
  /** Enum value colors as [{ key, value, color }], from field metadata: such a value shows as a Badge in its hue. */
  readonly colors?: RecordColors<T>;
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: 5.2 shows "5.20". */
  readonly decimals?: RecordDecimals<T>;
  /** Text shown when no record or fields are available. Defaults to "No record selected." */
  readonly emptyText?: string;
  readonly class?: string;
};

/** One record's values as a description list, with optional field labels and ordering. */
const DetailList = <T extends object>(props: DetailListProps<T>): JSX.Element => {
  const fields = createMemo(() => {
    if (props.record == null) return [];
    if (props.fields !== undefined) return props.fields;
    // A relationship's stored key (`ownerId`, labelled in `_labels`) reads as its field: "Owner".
    const labels = (props.record as { readonly _labels?: Readonly<Record<string, unknown>> })
      ._labels;
    return Object.keys(props.record)
      .filter((key) => key !== "id" && !key.startsWith("_"))
      .map((key) => ({
        key: key as keyof T & string,
        label: readableLabel(
          labels !== null &&
            typeof labels === "object" &&
            Object.hasOwn(labels, key) &&
            key.endsWith("Id")
            ? key.slice(0, -2)
            : key,
        ),
      }));
  });

  // One card, a label column as wide as the longest label (at least 7.5 rem) beside the values,
  // start-aligned; label over value under 30 rem.
  return (
    <Show
      when={fields().length > 0}
      fallback={<EmptyState title={props.emptyText ?? "No record selected."} />}
    >
      <div class={cn("@container rounded-xl border bg-card px-4 py-3 text-sm", props.class)}>
        <dl class="grid gap-y-3 @[30rem]:grid-cols-[minmax(7.5rem,max-content)_minmax(0,1fr)] @[30rem]:gap-x-6 @[30rem]:gap-y-2">
          <For each={fields()}>
            {(field) => (
              <div class="grid gap-0.5 @[30rem]:contents">
                <dt class="text-muted-foreground">{field.label}</dt>
                <dd class="min-w-0 break-words">
                  <RecordFieldValue
                    row={props.record}
                    field={field.key}
                    colors={props.colors}
                    decimals={props.decimals}
                  />
                </dd>
              </div>
            )}
          </For>
        </dl>
      </div>
    </Show>
  );
};

export { DetailList };
export type { DetailListField, DetailListProps };
