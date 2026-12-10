import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    KanbanBoard: {
      description:
        "Columns of record cards; a card drags to another column with the pointer or the keyboard, or moves from its menu.",
      guidance:
        "Pass columns ([{ id, label, color? }] in order; color is a palette hue such as an enum value's color and shows the label as a Badge; write the array in the attribute, or `as const` when it is declared outside the JSX, so color keeps its literal type), data, getRowId, getColumnId (the id of the column a row is in; a row in no listed column is not shown) and titleKey; fields ([{ key, header }]) shows each field as a line of its header and value under the title, leaving out titleKey and empty values; descriptionKey shows one field there without a header; a relationship's stored key (ownerId) shows the related record's title when the rows were read with labels: true, else its id; colors ([{ key, value, color }]) shows a value as a Badge in that hue. onMove(rowId, columnId) runs when a card is dropped in another column or moved from its menu: update that one field there and return the promise; a synchronous handler must write the rows or throw, since the card holds its column until the rows show it or change twice. Without onMove the cards do not drag. The card stays in its new column while the promise is pending, then until data shows it there or has changed twice; a rejection moves the card back and shows the error above the board. Cards keep the order of data; there is no order within a column. With onMove or actions each card has a \"⋯\" menu named Actions for <title>: with onMove it starts with Move to <column> for every other column, then actions(row)'s items, such as ConfirmedAction or a RecordFormButton's button. content(row) adds card content at the card's top end, before that menu, outside the card's drag button. Space picks a focused card up, the arrow keys move it, Space drops it and Escape cancels; a screen reader hears each step. Below the sm width the columns stack at full width; from sm they sit side by side sharing the board width, at least 14 rem each (the row scrolls sideways only below that), all as tall as the longest column, and the page scrolls past them; an empty column says No cards. While the rows load, show <LoadingState shape=\"board\" />. Use RecordCards for cards without columns.",
      relatedExports: ["RecordCards", "LoadingState", "ActionMenu"],
      section: "Data display",
    },
  },
});
