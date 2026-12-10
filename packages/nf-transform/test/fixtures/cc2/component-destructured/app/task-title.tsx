import { createMemo, createSignal } from "solid-js";
// Destructured props form: { task } aliases lower to prop-path reads.
export function TaskTitle({ task }: { task: Task }) {
  const [draft, setDraft] = createSignal("");
  const valid = createMemo(() => draft().trim().length > 0);
  function save() {
    setDraft("");
  }
  return (
    <Stack>
      <Text>title</Text>
      <Button id="save" onTap={save} disabled={valid}>Save</Button>
    </Stack>
  );
}
