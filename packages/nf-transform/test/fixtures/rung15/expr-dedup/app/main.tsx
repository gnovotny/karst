import { createSignal } from "solid-js";
import { collection } from "karst/db";
// Same expression text at two sites in one component — derive projects ONE
// `__m_<hash>` computed node (memo sharing). This fixture has two
// READ consumers (Text child + Button disabled), no bind edges; evaluation is
// shared (runtime pins the counter).
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;

export function TaskTitle(props: { task: Task }) {
  const [draft, setDraft] = createSignal("");
  return (
    <Stack>
      <Text>{draft().trim().length > 0}</Text>
      <Button id="go" label="Go" disabled={draft().trim().length > 0} />
    </Stack>
  );
}

const root = <TaskTitle task={taskA} />;
