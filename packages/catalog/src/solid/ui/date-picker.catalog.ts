import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    DatePicker: {
      description: "Date field with a popover calendar for one day, several days, or a day range.",
      guidance:
        'Days are ISO day strings (YYYY-MM-DD) with no time or time zone. mode is "single" (default; value string | null), "multiple" (string[]) or "range" ({ start, end } | null); onChange receives the same shape. Omitting value leaves the selection to the picker, seeded from defaultValue. Single and range modes take typed month, day and year segments, in that order whatever the browser language; a range reports null until both ends are entered and start is not after end. Multiple mode shows the chosen days as text, or placeholder when none. label names the field; months sets how many months the popover shows side by side; min and max bound selectable days; name submits the selection with an owning form. The calendar header\'s month and year Selects jump to a month. A value, min or max that is not a YYYY-MM-DD day throws. FormDatePicker binds a Formisch Date field instead.',
      relatedExports: ["Calendar", "FormDatePicker"],
    },
    Calendar: {
      description: "Always-visible month calendar selecting one day, several days, or a day range.",
      guidance:
        "Takes DatePicker's mode, value, defaultValue and onChange, with ISO day strings (YYYY-MM-DD). months shows that many months side by side; min and max bound selectable days; disabled and readOnly stop selection. A range takes two clicks, start then end. The header's month and year Selects jump to a month; arrow keys move between days and Enter selects.",
      section: "Controls and forms",
      directoryOrder: 14,
      relatedExports: ["DatePicker"],
    },
  },
  family: {
    id: "family/date-picker",
    title: "Date Picker",
    root: "DatePicker",
    members: [
      {
        exportName: "DatePicker",
      },
    ],
    description: "Date field with typed segments and a popover calendar.",
    guidance:
      "DatePicker is one component: its value is an ISO day string, a list of them, or a { start, end } range, per mode.",
    section: "Controls and forms",
    directoryOrder: 14,
  },
  example: `import { createSignal } from "solid-js";
import { DatePicker } from "karst/catalog";

export function DatePickerExample() {
  const [due, setDue] = createSignal<string | null>("2026-10-23");
  const [trip, setTrip] = createSignal<{ start: string; end: string } | null>(null);
  return (
    <div class="grid gap-4">
      <DatePicker label="Due" value={due()} onChange={setDue} />
      <DatePicker label="Trip" mode="range" months={2} value={trip()} onChange={setTrip} />
      <p>Due: {due() ?? "none"}; trip: {trip() ? \`\${trip()!.start} to \${trip()!.end}\` : "none"}</p>
    </div>
  );
}
`,
  probe: {
    text: "Due",
  },
});
