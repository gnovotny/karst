import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import { TextField, TextFieldInput, TextFieldLabel } from "karst/catalog";
import type { CollectionName } from "karst/db";
import { hole } from "karst/templates";

/** Search input sharing a query accessor with a RecordList or DataSource child. */
export function Filter() {
  const collection = hole<CollectionName>("collection", {
    doc: "The collection searched by the child.",
  });
  // The text lives in the URL's q, unless urlFilters is false.
  const inUrl =
    hole<boolean>("urlFilters", {
      required: false,
      doc: "False keeps this search out of the URL. Defaults to true: the URL's q holds its text (/tickets?q=printer), so a link or a reload shows the same search and Back steps to the one before. Set false on all but one when a page shows two lists with search, such as this Filter around a RecordList with a searchPlaceholder: both read and write q.",
    }) ?? true;
  const [searchParams, setSearchParams] = useSearchParams();
  const [own, setOwn] = createSignal("");
  const search = (): string => {
    if (!inUrl) return own();
    const value = searchParams.q;
    return (typeof value === "string" ? value : value?.[0]) ?? "";
  };
  // A new search adds a history entry; typing more replaces it.
  const setSearch = (text: string): void =>
    inUrl
      ? setSearchParams({ q: text === "" ? null : text }, { replace: search() !== "" })
      : void setOwn(text);
  const query: () => string = search;
  return (
    <section class="grid gap-4">
      {/* The search field with a leading icon. */}
      <TextField value={search()} onChange={setSearch} class="max-w-80">
        <TextFieldLabel>
          {hole<string>("label", {
            required: false,
            doc: "Search input label. Defaults to Search.",
          }) ?? "Search"}
        </TextFieldLabel>
        <div class="relative">
          <svg
            class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m21 21-4.34-4.34" />
            <circle cx="11" cy="11" r="8" />
          </svg>
          <TextFieldInput type="search" class="ps-8" />
        </div>
      </TextField>
      {hole<JSX.Element>("content", {
        provides: "collection",
        doc: "RecordList or DataSource. Bind its query slot to query and choose its searchField.",
      })}
    </section>
  );
}
