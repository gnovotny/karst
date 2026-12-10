import { createMemo, createSignal, For } from "solid-js";
import { collection } from "karst/db";
// <For> over entity-typed items: the template arrow lowers to a content-hash
// inline definition (doc 22 §4a Stage-1a lift); item reads inside
// the template are CC-2 $prop path reads. Entity items key by entity id — NO
// key selector. The key-free spelling is the pin.
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;
const taskB = null;

const taskList = createMemo(() => [taskA, taskB]);

export function TaskCard(props: { task: Task }) {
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

const root = <For each={taskList()}>{(task) => <TaskCard task={task} />}</For>;
