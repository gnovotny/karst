// Two instantiations. Nested top-level elements require string-literal ids (KST_UNRESOLVED_IDENTIFIER).
// Entity-typed props use bare Ident graph refs (ir.md PropValue; normalize propValue → Ident).
// Module-level binders give the Idents a resolve target (enforceElementIdsAndReferences).
import { TaskTitle } from "./task-title";
import { collection } from "karst/db";

export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const taskA = null;
const taskB = null;

const root = (
  <Stack>
    <TaskTitle id="ttA" task={taskA} />
    <TaskTitle id="ttB" task={taskB} />
  </Stack>
);
