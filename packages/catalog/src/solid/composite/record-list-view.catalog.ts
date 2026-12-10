import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    RecordListView: {
      description:
        "One collection's records as a table or as cards, with a filter bar, title links, a ⋯ menu of row actions, selection with bulk actions, empty states and a loading skeleton while the page reads.",
      guidance:
        "A RecordList instance renders this component from karst/catalog; place that template rather than this component, since it supplies the read, and change its columns, filters, sort, grouping, labels and actions through the template's slots. page(filters) returns { rows, total }, or a promise of it, for the filter bar's where object ({} when nothing is picked), and is called again when the filters change: rows carry id, _labels and _rollups (each aggregateColumns entry's value under its key; a remaining column shows the row's totalField less it), and total, given while filters are picked, is the count without them. With searchParams and onSearchParamsChange, the two values of useSearchParams(), the filters and the table search live in the URL's query, one key per filter field, preset for the pressed presets' labels and q for the search, so a link or a reload shows them and Back and Forward step through them; urlFilters false keeps them out. presentation is table or cards; titleKey is the title field, descriptionKey the detail field, columns [{ key, header }] defaulting to those two; on a card, each columns and aggregateColumns entry is a line, header then value, under the title and detail, except titleKey, descriptionKey, badge fields, a non-date groupKey and an empty value; badges [{ field, label }] shows each label beside the title while the row's boolean field is true. titleHref(row) gives a title's link unless titleLinks is false. rowActions(rowId, row) renders the row's ⋯ menu items, rowButtons(rowId, row) its buttons before that menu, bulkActions(selectedIds) the selection bar's actions (with any, rows have checkboxes), toolbarActions the toolbar's end. With no rows it shows, first that applies: No matches. with Clear filters while filters are picked; emptyText (default No results.) while query() is non-empty; No matches. while where is non-empty; else emptyText (default No records yet.). On a project page, only for a change the slots do not offer: read component/RecordListView/source with get_guidance, write it to src/catalog/RecordListView.tsx, import RecordListView from there in the page, and edit the copy; the instance then reads diverged, as after any hand edit, and the copy no longer follows the catalog.",
      relatedExports: ["DataTable", "RecordCards", "FilterBar", "ActionMenu", "EmptyState"],
      section: "Data display",
    },
  },
});
