import { TaskTitle } from "./task-title";
import { collection } from "karst/db";

export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

const root = (
  <Stack>
    <TaskTitle task={ref("taskA")} />
    <TaskTitle task={ref("taskB")} />
  </Stack>
);
