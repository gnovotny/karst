import { createSignal } from "solid-js";
// Definition file — removal multi-file case (definition vs call sites split).
// Task-5 annotated prop read: `{props.task.title}`.
export function TaskTitle(props: { task: Task }) {
  const [draft, setDraft] = createSignal("");
  function save() {
    setDraft("");
  }
  return (
    <Stack>
      <Text>{props.task.title}</Text>
      <Button id="save" onTap={save}>Save</Button>
    </Stack>
  );
}
