import { createSignal, Show } from "solid-js";
import { collection } from "karst/db";
// <Show> over a CC-2 component with the
// rung-1.5 inline arrow replaced by a named action (bind-position arrows are
// OUT of CC-3). fallback={<…/>} is a view-valued prop: the $child
// marker admitted only on a contract-declared view slot (doc 22 §4a;
// D10 narrowed — Show.fallback is the only such slot in CC-3).
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

export function TaskTitle(props: { task: Task }) {
  const [editing, setEditing] = createSignal(false);
  function beginEdit() {
    setEditing(true);
  }
  function save() {
    setEditing(false);
  }
  return (
    <Show when={editing()} fallback={<Text onTap={beginEdit}>{props.task.title}</Text>}>
      <Stack>
        <Button id="save" onTap={save}>Save</Button>
      </Stack>
    </Show>
  );
}

const root = <TaskTitle task={Task} />;
