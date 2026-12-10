import { createMemo, createSignal } from "solid-js";
// Exported TaskTitle: signal/memo/action body + shared top-level signal read.
// Task-5 annotated prop read: `{props.task.title}` (print regenerates this form).
const [shared] = createSignal(0);

export function TaskTitle(props: { task: Task }) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const valid = createMemo(() => draft().trim().length > 0 && shared() >= 0);
  function save() {
    setEditing(false);
  }
  return (
    <Stack>
      <Text>{props.task.title}</Text>
      <Button id="save" onTap={save} disabled={valid}>Save</Button>
    </Stack>
  );
}
