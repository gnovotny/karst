import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Rating: {
      description: "Read-only star display of a value out of a maximum.",
      guidance:
        'Pass value; it is clamped to 0..max and rounded to the nearest half star, drawn as a half star when it lands on one. max defaults to 5. The group is named "<value> out of <max>" unless aria-label is given. To edit a number field, use FormRating.',
      section: "Data display",
    },
  },
});
