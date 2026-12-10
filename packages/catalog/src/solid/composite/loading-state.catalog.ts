import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    LoadingState: {
      description:
        "Skeleton placeholder shaped like the loading content, shown after a 360 ms grace.",
      guidance:
        'Pass shape: "rows" for a table or list, "cards" for a card grid, "stat" for one statistic card, "detail" for a record\'s field rows, "board" for a KanbanBoard or "month" for an EventCalendar. It is a role="status" region named by label (default "Loading...") and appears only after 360 ms, so a fast answer shows nothing; it fades in, without motion when reduced motion is set. Use it as a Loading fallback: <Loading fallback={<LoadingState shape="rows" />}>...</Loading>. Use EmptyState once the content is known to be empty.',
      relatedExports: ["EmptyState", "Skeleton", "Spinner"],
      section: "Overlays and feedback",
    },
  },
});
