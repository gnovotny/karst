import { Title } from "@solidjs/meta";
import type { JSX } from "@solidjs/web";
import { createMemo, Errored, Loading, Show } from "solid-js";

import { pageTitle } from "../app-config";
import { pluralLabel, readableLabel } from "../readable-label";
import { ActionMenu } from "./action-menu";
import { DetailList } from "./detail-list";
import { ErrorState } from "./error-state";
import { LoadingState } from "./loading-state";
import { RecordValue } from "./record-value";

type RecordDetailViewProps = {
  /** The collection whose record is shown: its plural label is the path's link to `listPath`. */
  readonly collection: string;
  /**
   * The shown record's id accessor; undefined shows the empty state.
   * @binding
   */
  readonly id: () => string | undefined;
  /**
   * The record read for `id`, read under this component's loading state: null for a missing record.
   * @binding
   */
  readonly record: () => object | null | undefined;
  /**
   * The collection's list page accessor. With a path the head reads collection › title, the title
   * as `h1` and the document title as `pageTitle(title)`; without one the title is an `h2` alone.
   * @binding
   */
  readonly listPath?: () => string | undefined;
  /** The fields shown, in order, as stored keys with labels. Defaults to DetailList's fields. */
  readonly fields?: readonly { readonly key: string; readonly header: string }[];
  /**
   * Fields after `fields`, each showing the record's `_rollups` entry under its key, as
   * RecordListView's `aggregateColumns`: a `remaining` one shows the record's `totalField` less it,
   * empty while the total is; an entry's `emptyText` shows in place of an empty value.
   */
  readonly aggregateFields?: readonly {
    readonly key: string;
    readonly header: string;
    readonly [member: string]: unknown;
  }[];
  /** Number digits after the decimal point by key, such as { price: 2 }, from field metadata: 5.2 shows "5.20". */
  readonly decimals?: Readonly<Record<string, number>>;
  /** Enum value colors as `{ key, value, color }`: such a value shows as a Badge in its hue. */
  readonly colors?: readonly {
    readonly key: string;
    readonly value: string;
    readonly color:
      | "blue"
      | "green"
      | "amber"
      | "purple"
      | "teal"
      | "orange"
      | "pink"
      | "red"
      | "gray";
  }[];
  /** Actions beside the title, in order, such as an edit form. */
  readonly actions?: JSX.Element;
  /** Actions in the head's "⋯" menu, after `actions`; a destructive one sits last. */
  readonly menuActions?: JSX.Element;
  /** Content under the record's fields, shown while the record is. */
  readonly sections?: JSX.Element;
};

type Row = Readonly<Record<string, unknown>>;

/** Equal JSON content: a re-run page passes equal fills as new arrays, which must keep the DOM. */
const sameContent = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

// Every prop is read where it renders, in a tracked scope, so an adopted instance shows the props a
// re-run of its page passes.
/**
 * One record's page body: a head with its title, actions and "⋯" menu, its fields as a DetailList,
 * then sections. A loading skeleton shows while the record reads, and ErrorState with Try again in
 * its place when the read fails; no id or a missing record shows DetailList's empty state.
 */
const RecordDetailView = (props: RecordDetailViewProps): JSX.Element => {
  const stored = () => props.record() as Row | null | undefined;
  // Each aggregate field's value beside the stored fields; a remaining one is its total less it.
  const record = createMemo(
    () => {
      const row = stored();
      if (row === null || row === undefined || props.aggregateFields === undefined) return row;
      const rolled: Record<string, unknown> = {
        ...row,
        ...(row._rollups as Readonly<Record<string, unknown>> | undefined),
      };
      for (const { key, aggregate, totalField, emptyText } of props.aggregateFields) {
        if (aggregate === "remaining") {
          const total = row[totalField as string];
          const used = rolled[key];
          rolled[key] = typeof total === "number" && typeof used === "number" ? total - used : null;
        }
        if (typeof emptyText === "string" && (rolled[key] ?? "") === "") rolled[key] = emptyText;
      }
      return rolled;
    },
    { equals: sameContent },
  );
  const shown = () => record()?.id === props.id() && props.id() !== undefined;
  const listPath = () => props.listPath?.();
  // Stored keys with labels as DetailList takes them, then the aggregate fields; no fields and no
  // aggregate fields leave DetailList's default.
  const fields = createMemo(
    () => {
      const aggregates = (props.aggregateFields ?? []).map((row) => ({
        key: row.key,
        label: row.header,
      }));
      if (props.fields === undefined && aggregates.length === 0) return undefined;
      if (props.fields !== undefined)
        return [...props.fields.map((row) => ({ key: row.key, label: row.header })), ...aggregates];
      // DetailList's default: every stored key but id and _ keys, a labelled `ownerId` as "Owner".
      const row = stored() ?? {};
      const labels = (row._labels ?? {}) as object;
      const shown = Object.keys(row)
        .filter((key) => key !== "id" && !key.startsWith("_"))
        .map((key) => ({
          key,
          label: readableLabel(
            Object.hasOwn(labels, key) && key.endsWith("Id") ? key.slice(0, -2) : key,
          ),
        }));
      return [...shown, ...aggregates];
    },
    { equals: sameContent },
  );
  const title = (): JSX.Element => <RecordValue value={record()?._label ?? record()?.id} />;
  // The page title's text: a boolean label reads Yes or No, as RecordValue shows it (this file imports
  // only public catalog exports, so the rule is written here).
  const titleText = (): string => {
    const label = record()?._label ?? record()?.id;
    return typeof label === "boolean" ? (label ? "Yes" : "No") : String(label);
  };
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="detail" />}>
        <Show when={shown()}>
          {/* The head with a path: the parent a quiet link, a chevron, then the title. */}
          <div class="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-1.5">
              <Show when={listPath()}>
                {(href) => (
                  <>
                    <Title>{pageTitle(titleText())}</Title>
                    <a
                      href={href()}
                      class="shrink-0 rounded-md px-1.5 py-0.5 -ms-1.5 text-2xl font-semibold tracking-tight text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      {pluralLabel(props.collection)}
                    </a>
                    {/* Lucide chevron-right, inline: this file imports only public catalog exports. */}
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                      class="size-5 shrink-0 text-muted-foreground"
                    >
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </>
                )}
              </Show>
              <Show
                when={listPath() !== undefined}
                fallback={
                  <h2 class="min-w-0 truncate text-2xl font-semibold tracking-tight">{title()}</h2>
                }
              >
                <h1 class="min-w-0 truncate text-2xl font-semibold tracking-tight">{title()}</h1>
              </Show>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              {props.actions}
              <ActionMenu>{props.menuActions}</ActionMenu>
            </div>
          </div>
        </Show>
        <DetailList
          record={record()}
          fields={fields()}
          colors={props.colors}
          decimals={props.decimals}
        />
        <Show when={shown()}>{props.sections}</Show>
      </Loading>
    </Errored>
  );
};

export { RecordDetailView };
export type { RecordDetailViewProps };
