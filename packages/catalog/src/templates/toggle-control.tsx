import { SwitchRoot, SwitchControl, SwitchLabel, SwitchThumb } from "karst/catalog";
import { hole } from "karst/templates";

/** A labelled switch bound to a StateBoolean's value. */
export function ToggleControl() {
  const value = hole<() => boolean>("value", {
    kind: "scope-binding",
    doc: "The enclosing StateBoolean's value binding.",
  });
  const setValue = hole<(next: boolean) => void>("setValue", {
    kind: "scope-binding",
    doc: "The enclosing StateBoolean's setValue binding.",
  });
  return (
    <SwitchRoot
      class="flex items-center gap-2"
      checked={value()}
      onChange={(next: boolean) => setValue(next)}
    >
      <SwitchControl>
        <SwitchThumb />
      </SwitchControl>
      <SwitchLabel>
        {hole<string>("label", { doc: "The switch label, such as Show completed." })}
      </SwitchLabel>
    </SwitchRoot>
  );
}
