import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Comments: {
      description: "A comment thread with an add box.",
      guidance:
        'Pass comments as { id, body, author, createdAt } in display order (author and createdAt may be null; an author shows with an initials avatar and a null author hides both, a null createdAt hides the time) and onAdd, an async function receiving the draft body. Send, at the end of the text box, or Ctrl+Enter (Cmd+Enter on a Mac) posts without a confirm dialog; a rejection keeps the draft and shows an alert under the box, and success clears it. Optional emptyText (default "No comments yet."), the title of the EmptyState shown without comments, and placeholder. Bodies render as plain text, and times render relative to now with the full date as a tooltip.',
      relatedExports: ["TextFieldTextArea", "Button"],
      section: "Data display",
    },
  },
});
