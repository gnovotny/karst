import { createMemo, createSignal } from "solid-js";
import { collection } from "karst/db";
// Read-position expressions — §9.4 spellings: attr-value `invalid={!valid()}`
// and JSX-child `{draft().trim().length > 0}`. Both admit as memo
// body-slice lifts with identity `__m_<hash>` (–D4). Bare getter
// `value={draft()}` is NOT lifted.
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;

export function TaskTitle(props: { task: Task }) {
  const [draft, setDraft] = createSignal("");
  const valid = createMemo(() => draft().trim().length > 0);
  return (
    <Stack>
      <Input value={draft()} invalid={!valid()} />
      <Text>{draft().trim().length > 0}</Text>
    </Stack>
  );
}

const root = <TaskTitle task={taskA} />;
