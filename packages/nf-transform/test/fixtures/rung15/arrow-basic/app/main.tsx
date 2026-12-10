import { createSignal } from "solid-js";
import { collection } from "karst/db";
// Bind-position inline arrow — §9.4's `onTap={() => setEditing(true)}`
// inside a component. Zero-param handler-body-slice lift; identity
// `__h_<hash>` derived-inline. Named `action` binds stay
// unchanged; this fixture pins the bare-arrow surface.
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;

export function TaskTitle(props: { task: Task }) {
  const [editing, setEditing] = createSignal(false);
  return <Text onTap={() => setEditing(true)}>{props.task.title}</Text>;
}

const root = <TaskTitle task={taskA} />;
