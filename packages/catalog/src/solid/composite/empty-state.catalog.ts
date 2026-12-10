import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    EmptyState: {
      description: "Centred message for an empty list, table or page, with an optional action.",
      guidance:
        'Pass title, the message ("No invoices yet."), and optionally description, a muted line under it, and action, a control such as a Button that creates the first record or clears a search. It has no frame; place it where the content would be. DataTable, RecordCards, DetailList, RecordTimeline and Comments show it for their own empty and no-match states; use it in pages for other empty content. Use LoadingState while the content loads.',
      relatedExports: ["LoadingState", "Button"],
      section: "Overlays and feedback",
    },
  },
});
