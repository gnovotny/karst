import { createSignal } from "solid-js";
// Invalid (#136 ③): `.set` exact-arity-1 only. KST_UNSUPPORTED_SOURCE_FORM at
// graph normalize (named action bodies + bind-arrows).
const [editing, setEditing] = createSignal(false);

export function Card(props: { label: string }) {
  return <Text onTap={() => setEditing(true, false)}>{props.label}</Text>;
}

const root = <Card label="x" />;
