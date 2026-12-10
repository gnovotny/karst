// Call sites inside ComponentDecl body — replaceFunctionBody/componentSpans.
// Keep the optional typed-empty parameter here as coverage distinct from `App()`.
// Entity-typed props: bare Ident graph refs (ir.md PropValue; normalize → Ident).
// Module binders resolve the names (free-refs + layered namespace).
import { TaskTitle } from "./task-title";
import { collection } from "karst/db";

export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;
const taskB = null;

export function App(props: {}) {
  return (
    <Stack>
      <TaskTitle id="ttA" task={taskA} />
      <TaskTitle id="ttB" task={taskB} />
    </Stack>
  );
}

const root = <App />;
