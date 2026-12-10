import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    EventCalendar: {
      description:
        "A read-only month or week of events from records, with a Month and Week switch, previous, next and Today.",
      guidance:
        'Pass getRowId, dateKey (a date field: the event\'s day; a Date, an ISO instant or an ISO day), titleKey, and the events: data, every one at once, or load(range), called with the shown days { from, to } (YYYY-MM-DD, at most 42) and again after each move, such as a server read of that range; while load\'s first answer is pending the days show <LoadingState shape="month" />. Pass dateOnly when the field holds days, so each event shows on its own day in every time zone and without a time; by default the column decides (days when every date is UTC midnight). Weeks start on Monday. A Month and Week switch picks the view: a month grid, a day listing three events in time order and a "+N more" button that lists them all, or the seven days of one week, each listing every event. initialView ("month" or "week", default month) picks the first view, and initialDate (a day "YYYY-MM-DD", or a month "YYYY-MM" for its first day) the month or week shown first, else today\'s; previous and next step a month or a week, and Today returns. Switching to week from the month holding today shows today\'s week. An event is a link when eventHref(row) returns one, else a button calling onOpen(rowId), such as selecting its record; selectedId marks one event. A month or week without events keeps its days under emptyText (default No events this month. or No events this week.). Below 40 rem of width the period becomes a list of its own days; from 40 to 80 rem the cells keep each title and drop its time. Use RecordTimeline for a dated list without a grid.',
      relatedExports: ["DatePicker", "RecordTimeline", "LoadingState"],
      section: "Data display",
    },
  },
});
