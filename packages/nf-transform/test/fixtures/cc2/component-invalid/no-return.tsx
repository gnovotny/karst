import { createSignal } from "solid-js";
// Invalid: component body with no return → KST_COMPONENT_DECLARATION_FORM_INVALID (body grammar).
export function BadCard(props: { label: string }) {
  const [draft, setDraft] = createSignal("");
}
