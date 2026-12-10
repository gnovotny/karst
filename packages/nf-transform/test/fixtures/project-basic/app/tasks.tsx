import { collection, find } from "karst/db";

export const Task = collection("task", {
  title: { type: "text", required: true },
  done: { type: "boolean", default: false },
});

export function listTasks() {
  "use server";
  return find({ collection: "task" });
}

function formatTitle(title: string) {
  return title.trim();
}
