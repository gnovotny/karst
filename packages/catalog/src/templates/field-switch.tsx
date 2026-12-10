import type { JSX } from "@solidjs/web";
import { Switch as SolidSwitch } from "solid-js";
import { hole } from "karst/templates";

/**
 * Shows the content of its first case whose comparison is true, such as one panel per status; an
 * optional fallback shows while no case matches. FieldCases compare a record's field (use it as a
 * RecordDetail section); ValueCases compare a bound accessor such as a StateText's value.
 */
export function FieldSwitch() {
  return (
    <SolidSwitch
      fallback={
        <>
          {hole<JSX.Element>("fallback", {
            required: false,
            doc: "Shown while no case matches. Omit to show nothing.",
          })}
        </>
      }
    >
      {hole<JSX.Element[]>("cases", {
        kind: "child-list",
        templates: ["FieldCase", "ValueCase"],
        doc: "FieldCase or ValueCase children, in order; the first whose comparison is true is shown.",
      })}
    </SolidSwitch>
  );
}
