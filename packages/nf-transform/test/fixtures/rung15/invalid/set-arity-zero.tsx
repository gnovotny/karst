import { createSignal } from "solid-js";
// Invalid (#136 ③): `.set` exact-arity-1 only. KST_UNSUPPORTED_SOURCE_FORM at
// graph normalize. Message shape mirrors the transition-callable lane
// ("exactly one value is admitted").
const [editing, setEditing] = createSignal(false);

export function Card(props: { label: string }) {
  return <Text onTap={() => setEditing()}>{props.label}</Text>;
}

const root = <Card label="x" />;
