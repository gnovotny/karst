import { constructTable } from "@tanstack/table-core";
import { createEffect, merge, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { RowData, Table, TableFeatures, TableOptions } from "@tanstack/table-core";

import { FlexRender } from "./FlexRender";
import { solidReactivity } from "./reactivity";

export type SolidTable<TFeatures extends TableFeatures, TData extends RowData> = Table<
  TFeatures,
  TData
> & {
  /**
   * Creates a reactive render boundary. The child function reads the table
   * atoms it needs, so Solid only tracks those atom reads.
   */
  Subscribe: (props: {
    children: (atoms: Table<TFeatures, TData>["atoms"]) => JSX.Element;
  }) => JSX.Element;
  /**
   * Convenience FlexRender component attached to the table instance for
   * rendering headers, cells, or footers with custom markup.
   *
   * @example
   * <table.FlexRender header={header} />
   * <table.FlexRender cell={cell} />
   * <table.FlexRender footer={footer} />
   */
  FlexRender: typeof FlexRender;
};

/**
 * Creates a Solid table instance backed by Solid-tracked TanStack Store atoms.
 *
 * Table APIs and atom reads participate in Solid dependency tracking, so
 * computations that read a specific slice can update without invalidating
 * unrelated UI. Use `table.Subscribe` to create atom-tracked render boundaries.
 *
 * @example
 * ```tsx
 * const table = createTable({
 *   features,
 *   columns,
 *   get data() {
 *     return data()
 *   },
 * })
 * ```
 */
export function createTable<TFeatures extends TableFeatures, TData extends RowData>(
  tableOptions: TableOptions<TFeatures, TData>,
): SolidTable<TFeatures, TData> {
  const reactivity = solidReactivity();

  const mergedOptions = merge(tableOptions, {
    features: {
      coreReactivityFeature: reactivity,
      ...tableOptions.features,
    },
  }) as any;

  const resolvedOptions = merge(
    {
      mergeOptions: (
        defaultOptions: TableOptions<TFeatures, TData>,
        options: TableOptions<TFeatures, TData>,
      ) => {
        return merge(defaultOptions, options);
      },
    },
    mergedOptions,
  ) as TableOptions<TFeatures, TData>;

  // constructTable spreads the options, reading every getter untracked. Solid 2 refuses an untracked
  // read of pending async data, so construct without `data`; syncOptions merges the getter back.
  const table = constructTable(
    merge(resolvedOptions, { data: [] }) as TableOptions<TFeatures, TData>,
  ) as unknown as SolidTable<TFeatures, TData>;

  const syncOptions = () => {
    table.setOptions((prev) => {
      return merge(prev, mergedOptions) as TableOptions<TFeatures, TData>;
    });
  };

  // Solid 2 port: 1.x used `createComputed`, which Solid 2 removed and whose first run was
  // synchronous. constructTable spreads the options, which reads getters such as `data` once;
  // merging them back now keeps those getters live. The effect then republishes the options when a
  // controlled state slice changes, so table-core syncs it.
  syncOptions();
  createEffect(
    () => {
      const userState = tableOptions.state;
      if (userState) {
        for (const key in userState) {
          void (userState as Record<string, unknown>)[key];
        }
      }
    },
    syncOptions,
    { defer: true },
  );

  onCleanup(() => reactivity.unmount?.());

  table.Subscribe = (props: {
    children: (atoms: Table<TFeatures, TData>["atoms"]) => JSX.Element;
  }) => {
    return props.children(table.atoms as Table<TFeatures, TData>["atoms"]);
  };

  table.FlexRender = FlexRender;

  return table;
}
