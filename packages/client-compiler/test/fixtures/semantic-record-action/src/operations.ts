import { GET } from "@solidjs/web/server-functions";
// @ts-ignore -- `karst/db` is resolved by the installed project, not the test-owner package.
import { drizzle, find, remove, update } from "karst/db";
// @ts-ignore -- the generated table is supplied by the installed project.
import { project } from "karst/db/schema";
import type { ProjectActionInput, ProjectRow } from "./schema";

type StoredProjectRow = {
  id: string;
  name: string | null;
  ownerId: string | null;
  workspaceId: string | null;
  status: "active" | "archived" | null;
};

export const listProjects = GET(async (
  workspaceId: string,
  status: ProjectRow["status"],
  search: string,
): Promise<readonly ProjectRow[]> => {
  "use server";
  const rows: readonly StoredProjectRow[] = await find({
    collection: "project",
    where: { workspaceId: { equals: workspaceId } },
    select: { id: true, name: true, ownerId: true, workspaceId: true, status: true },
  });
  const needle = search.toLowerCase();
  return rows.map((row: StoredProjectRow) => {
    if (row.id === null || row.name === null || row.ownerId === null ||
      row.workspaceId === null || row.status === null) throw new Error("Invalid project row");
    return { id: row.id, name: row.name, ownerId: row.ownerId,
      workspaceId: row.workspaceId, status: row.status };
  }).filter((row: ProjectRow) => row.status === status && row.name.toLowerCase().includes(needle));
});

export async function archiveProject(input: ProjectActionInput): Promise<null> {
  "use server";
  await update({ collection: "project", id: input.projectId, data: { status: "archived" } });
  return null;
}

export async function restoreProject(input: ProjectActionInput): Promise<null> {
  "use server";
  await update({ collection: "project", id: input.projectId, data: { status: "active" } });
  return null;
}

export async function deleteProject(input: ProjectActionInput): Promise<null> {
  "use server";
  await remove({ collection: "project", id: input.projectId });
  return null;
}

/** Called once by fixture setup before the authoring trial. */
export async function seedProjects(): Promise<null> {
  "use server";
  await drizzle.insert(project).values({
    id: "00000000-0000-4000-8000-000000000001", name: "Alpha", ownerId: "owner-north", workspaceId: "workspace-a", status: "active",
  });
  await drizzle.insert(project).values({
    id: "00000000-0000-4000-8000-000000000002", name: "Beta", ownerId: "owner-south", workspaceId: "workspace-a", status: "active",
  });
  await drizzle.insert(project).values({
    id: "00000000-0000-4000-8000-000000000003", name: "Gamma", ownerId: "owner-west", workspaceId: "workspace-a", status: "archived",
  });
  return null;
}
