import { createMemo, createSignal, Loading } from "solid-js";
import { action, query, revalidate } from "@solidjs/router";
import { RecordCollection } from "./record-collection";
import { archiveProject, deleteProject, listProjects, restoreProject } from "./operations";
import type { ProjectRow } from "./schema";

export const projects = query(listProjects, "fixture-projects");
export const archive = action(archiveProject, "fixture-archive-project");
export const restore = action(restoreProject, "fixture-restore-project");
export const remove = action(deleteProject, "fixture-delete-project");

export function Projects(props: { workspaceId: string }) {
  const columns = [
    { heading: "Project", cell: (row: ProjectRow) => row.name },
    { heading: "Owner", cell: (row: ProjectRow) => row.ownerId },
  ] as const;
  const [search, setSearch] = createSignal("");
  const activeRows = createMemo(() => projects(props.workspaceId, "active", search()));
  const archivedRows = createMemo(() => projects(props.workspaceId, "archived", search()));

  const captureActiveRefresh = () => {
    const workspaceId = props.workspaceId;
    const searchText = search();
    const refreshKey = projects.keyFor(workspaceId, "active", searchText);
    return async () => {
      revalidate(refreshKey);
      await projects(workspaceId, "active", searchText);
    };
  };
  const captureArchivedRefresh = () => {
    const workspaceId = props.workspaceId;
    const searchText = search();
    const refreshKey = projects.keyFor(workspaceId, "archived", searchText);
    return async () => {
      revalidate(refreshKey);
      await projects(workspaceId, "archived", searchText);
    };
  };

  const view = <main>
    <label>Search projects <input value={search()} onInput={event => setSearch(event.currentTarget.value)} /></label>
    <section aria-label="Active projects">
      <h2>Active projects</h2>
      <Loading fallback={<p>Loading active projects</p>}>
        <RecordCollection
          rows={activeRows()}
          rowKey={row => row.id}
          columns={columns}
          presentation="table"
          toolbar={<span>Active project tools</span>}
          captureRefresh={captureActiveRefresh}
        />
      </Loading>
    </section>
    <section aria-label="Archived projects">
      <h2>Archived projects</h2>
      <Loading fallback={<p>Loading archived projects</p>}>
        <RecordCollection
          rows={archivedRows()}
          rowKey={row => row.id}
          columns={columns}
          presentation="cards"
          toolbar={<span>Archived project tools</span>}
          captureRefresh={captureArchivedRefresh}
        />
      </Loading>
    </section>
  </main>;
  return view;
}
