import { createSignal } from "solid-js";
// Historical opening fixture: this untyped native event parameter now admits.
const [editing, setEditing] = createSignal(false);

export function Card(props: { label: string }) {
  return <Text onTap={(e) => setEditing(true)}>{props.label}</Text>;
}
