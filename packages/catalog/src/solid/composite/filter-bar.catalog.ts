import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    FilterBar: {
      description: "One row of filter pills and chips, one per field, that reports a where object.",
      guidance:
        "Pass fields, each { name, label, kind } with kind enum (add options, and optionally colors as [{ value, color }] with palette hues to show those options as colored Badges; more than six options make one chip opening a searchable list; add multiple: true for a multiple enum), boolean, date or number, or relationship (add loadOptions returning { value, label } options), and onChange, which receives a where object. Relationship options load once and select several IDs as { in }; a loading state precedes the control. An enum field selects several options and gives { in }, or with multiple: true { includes_any }, matching records that hold any of them; a boolean gives { equals } for Yes or No and is inactive on Any; a date field has From and To DatePickers and gives greater_than_equal and less_than Date bounds, with To inclusive of its day: at UTC midnight, where date-only values are stored, or at the viewer's local midnight for a field named in dateTime, whose values are instants with a time; a number field has Min and Max inputs and gives finite greater_than_equal and less_than_equal bounds, both inclusive, either one alone active, and empty or partial input leaves a bound inactive. Enum and boolean fields show as pills; date, number and relationship fields as chips that name the field and its value and open their inputs in a popover. Only fields with a selection are included; none gives {}, otherwise { and: [...] }. Clear shows while any filter is set, resets every input and gives {}. From after To, or Min above Max, shows an error and still reports the range, which matches no rows. To keep the picks in the URL, pass query, the searchParams of useSearchParams(), and write onChange's second argument, the picks as URL keys with null for each unset one, with setSearchParams, passing its third, { replace }, as the options: the bar shows the query's picks, and a later query with other picks (Back, Forward, a link) makes the bar again from it. filterBarQueryWhere reads the same query's where.",
      relatedExports: ["ToggleGroup", "DatePicker", "Popover"],
      section: "Controls and forms",
    },
  },
});
