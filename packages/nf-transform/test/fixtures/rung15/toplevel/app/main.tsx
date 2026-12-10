import { createSignal } from "solid-js";
import { collection } from "karst/db";
// Top-level view: bind-position arrow + graph-value member read `{task.title}`
// where `task` is a graph value (not a component prop). Both contexts, one
// grammar; top-level lifted nodes take file-scoped private
// identity `file#__h_<hash>` / `file#__m_<hash>`.
export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const task = null;
const [editing, setEditing] = createSignal(false);

// Nested document elements (under a top-level VarDecl root) require a
// string-literal id — KST_UNRESOLVED_IDENTIFIER (enforceElementIdsAndReferences).
const root = (
  <Stack>
    <Text id="title" onTap={() => setEditing(true)}>{task.title}</Text>
  </Stack>
);
