import { lazyExport } from "../lib/lazy-export";

// The date components (Kobalte DatePicker, Calendar, DateField) load on first render. The implementation is date-picker-impl.tsx.
const module = {
  moduleUrl: "karst/catalog/date-picker",
  load: () => import("./date-picker-impl"),
};

export type {
  CalendarProps,
  DatePickerProps,
  DateRange,
  DateSelectionProps,
} from "./date-picker-impl";
export const DatePicker = lazyExport(module, "DatePicker");
export const Calendar = lazyExport(module, "Calendar");
