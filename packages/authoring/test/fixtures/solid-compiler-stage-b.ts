// Archived opening sources. Keep these independent of later authoring workarounds.
// NATIVE_APP: 432fe9fff, packages/project-service/test/local-process-lifecycle.test.ts.
export const stageBOriginalApp = `
import { query } from "@solidjs/router";
import { createLoadingBoundary, createMemo } from "solid-js";
import { withLiveRefresh } from "karst/reactive-data";
import { listTasks } from "./query-source";
export const tasks = withLiveRefresh(query(listTasks, "tasks"));
export default function App() {
  const rows = createMemo(() => tasks(location.search));
  const visible = createLoadingBoundary(
    () => JSON.stringify(rows()),
    () => "loading",
  );
  return <main>{visible()}</main>;
}
`;

// Managed support modules from the same lifecycle revision.
export const stageBManagedSupport = [
  { path: "src/schema.ts", source: `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true } });
` },
  { path: "src/query-source.ts", source: `
import { GET } from "@solidjs/web/server-functions";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export const listTasks = GET(async (_browser: string): Promise<readonly { id: string; title: string | null }[]> => {
  "use server";
  return drizzle.select({ id: task.id, title: task.title }).from(task);
});
` },
  { path: "src/write-source.ts", source: `
"use server";
"use esm";
import { drizzle } from "karst/db";
import { task } from "karst/db/schema";
export function persistTask(id: string, title: string): any {
  return drizzle.insert(task).values({ id, title });
}
` },
];
