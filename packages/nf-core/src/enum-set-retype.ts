/**
 * The way through a change between an enum of one value and a multiple enum (design D1): a stored
 * value keeps its form, so no save retypes the field. The values move to a new field of the other
 * form, `<field>List` or `<field>Single`, by `data_update`. The declaration edit's refusal
 * (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, `@karst/db` shape transition) and a field add's or collection
 * update's refusal print the same steps; only step 1, how the new field is added, differs.
 */

/** The new field's name before a caller makes it unique: `<field>List` for a multiple enum, else `<field>Single`. */
export function enumSetRetypeFieldNameV1(field: string, multiple: boolean): string {
  return `${field}${multiple ? "List" : "Single"}`;
}

/**
 * The lead and numbered steps that move enum `field`'s `values` to the new field `added`, a
 * multiple enum when `multiple`, else an enum of one value. `subject` opens the text, such as
 * "this change makes Task field tag a single enum; it is declared a multiple enum"; `first` is
 * step 1 without its number. Step 2 fills `added` with one `data_update` per value, each filling
 * only empty values, in order of preference toward one value; step 3 moves the uses, then a
 * `Check:` line.
 */
export function enumSetRetypeStepsV1(input: {
  readonly subject: string;
  readonly field: string;
  readonly added: string;
  readonly values: readonly string[];
  readonly multiple: boolean;
  readonly first: string;
}): string {
  const { field, added, multiple } = input;
  const example = input.values[0] ?? "<value>";
  const second = input.values[1] ?? "<next value>";
  const fill = multiple
    ? `such as where ${JSON.stringify({ [field]: example })} and data ${JSON.stringify({ [added]: [example] })}; each fills only empty values, so it runs without asking the person`
    : `in order of preference (the person's if they gave one, else the order of values), since a record that holds several values keeps the first that fills it: start with where ${JSON.stringify({ [field]: { includes: example } })} and data ${JSON.stringify({ [added]: example })}, then add ${JSON.stringify({ [added]: { exists: false } }).slice(1, -1)} to each later where, such as where ${JSON.stringify({ [field]: { includes: second }, [added]: { exists: false } })} and data ${JSON.stringify({ [added]: second })}; each fills only empty values, so it runs without asking the person`;
  return (
    `${input.subject}, and a stored value keeps its form, so ${multiple ? "the sets go" : "single values go"} in a new field. ` +
    `In order: 1. ${input.first} ` +
    `2. Once that save is live, fill ${added} with one data_update per value of ${field}, ${fill}. ` +
    `3. Move reads, writes and bindings to ${added}, then remove ${field}. Check: step 1's save returns "saved", and data_find shows a ${added} value on every record that has a ${field}.`
  );
}
