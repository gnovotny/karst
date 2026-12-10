/**
 * The string props a `karst/catalog` component shows as text, and how (catalog spec, Filling):
 * `verbatim`, as a text node equal to the value whole, so a template fill printed through it can be
 * typed over on the page; `formatted`, inside a longer text, so the fill counts as another place
 * but is never typed over. Any other prop of a component reads its value some other way. Each entry
 * has a render test in `test/shown-text-props.test.tsx`, so a component change cannot make one
 * false silently. A component's children are never declared: none is proven to show them as text.
 */
export const SHOWN_TEXT_PROPS: Readonly<
  Record<string, Readonly<Record<string, "verbatim" | "formatted">>>
> = Object.freeze({
  AppNav: Object.freeze({ title: "verbatim" }),
  ChoiceAction: Object.freeze({ label: "verbatim" }),
  ConfirmedAction: Object.freeze({ label: "verbatim" }),
  CreateRecordForm: Object.freeze({ label: "verbatim", submitLabel: "verbatim" }),
  DataTable: Object.freeze({ emptyText: "verbatim" }),
  EventCalendar: Object.freeze({ emptyText: "verbatim" }),
  InviteForm: Object.freeze({ heading: "verbatim" }),
  RecordListView: Object.freeze({ emptyText: "verbatim", createLabel: "formatted" }),
  RecordTimeline: Object.freeze({ emptyText: "verbatim" }),
  SignInForm: Object.freeze({ heading: "verbatim" }),
  Statistic: Object.freeze({ label: "verbatim", description: "verbatim" }),
});
