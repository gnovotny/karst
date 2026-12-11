/**
 * KST_HOME_PAGE_REMOVED: a saved project write took `/` from a page that served it to none, so
 * the app answers `/` with its not-found page (`UnservedLinksV1.check`'s `homeRemoved` decides
 * that). An assembly update that turns a part off, such as `withReadOnlyPage: false` on a CRUD
 * whose read-only page sat at `/` (the 2026-11-27 tool-library trial), is the usual cause.
 *
 * The notice leads with the move of the page that shows what the request's home page shows,
 * printing, per page an assembly part still holds at a static URL, the one `assembly.update` that
 * moves it to `/` (`changes.placements`) and ends its old URL; placing a page at `/` by hand,
 * which keeps every URL, is the exception, as in KST_HOME_PAGE_STILL_PLACEHOLDER. Pure over
 * the saved snapshot: its assembly records and file-page structure.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { assemblyRecordFromNodeV1, assemblyRecordNodeV1, type JsonValue } from "@karst/nf-core";
import { Assembly } from "@karst/nf-core/nodes";
import { homeChoiceLinesV1, homeWriteV1, type HomeMoveV1 } from "./home-placeholder-notice.js";
import type { SourceTargetSnapshotV1 } from "./source-target-authoring.js";

/** Each present route part of the saved assemblies at a static URL other than `/`, in file order. */
function partPages(saved: SourceTargetSnapshotV1): readonly HomeMoveV1[] {
  const routes = saved.filePages?.routes;
  const urlOf = (placement: Readonly<Record<string, JsonValue>>): string | undefined => {
    if (typeof placement.routePath === "string") return placement.routePath;
    if (typeof placement.path !== "string") return undefined;
    return routes?.find((row) => row.role === "page" && row.file === placement.path)?.fullPath;
  };
  const pages: HomeMoveV1[] = [];
  for (const file of saved.norm.files) {
    const node = assemblyRecordNodeV1(file.nf);
    if (node === undefined) continue;
    const record = assemblyRecordFromNodeV1(node);
    for (const [part, row] of Object.entries(record.parts)) {
      if (row.state !== "present" || row.placement?.kind !== "route") continue;
      const path = urlOf(row.placement);
      // A URL with a parameter is a record page, never a home page.
      if (path === undefined || path === "/" || /[:*[]/u.test(path)) continue;
      pages.push({ path, assembly: Assembly.id(node), part });
    }
  }
  return pages;
}

/** The notice for a saved project write that removed the page at `/`. */
export function homeRemovedNoticeV1(saved: SourceTargetSnapshotV1): GateDiagnostic {
  const pages = partPages(saved);
  const directory = saved.filePages?.directory;
  const file = directory === undefined ? undefined : `${directory}/index.tsx`;
  // A file at `/`'s path that serves no page (a dropped default export, or a part turned off
  // that left other code) is edited, never overwritten.
  const exists = file !== undefined && saved.norm.files.some((row) => row.path === file);
  const page = {
    ...(file === undefined ? {} : { file }),
    ...(exists ? { exists: true as const } : {}),
  };
  return {
    code: "KST_HOME_PAGE_REMOVED",
    fault: "user",
    message: homeRemovedMessageV1({ ...page, pages }),
    repair: {
      id: "place-home-page",
      params: { ...page, pages: pages.map((row) => ({ ...row })) },
    },
  };
}

/**
 * The notice's message, from its `repair.params`: the page file to add under file pages (else a
 * `route.create`), `exists` when that file is still there, so it is edited rather than written
 * whole, and the pages a printed update moves to `/`. The move of the page that shows
 * what the request's home page shows leads, as in KST_HOME_PAGE_STILL_PLACEHOLDER
 * ({@link homeChoiceLinesV1}).
 */
export function homeRemovedMessageV1(params: {
  readonly file?: string;
  readonly exists?: true;
  readonly pages: readonly HomeMoveV1[];
}): string {
  const link = params.pages[0]?.path;
  const shows = "shows what the request's home page shows and links the other pages it needs";
  const place =
    params.file === undefined
      ? `create a route for / with application_write {"kind":"route.create","path":"/","component":{"kind":"component","path":"<page module>","name":"<component>"}} whose component ${shows}`
      : params.exists === true
        ? `edit ${params.file}, which still holds code: read it, then send source_edit ${JSON.stringify({ files: [{ kind: "replace", path: params.file, replacements: [{ oldText: "<its text to change>", newText: "<the new text>" }] }] })} so the file keeps its other code and gains a default export that shows what the request's home page shows and a link to each other page it needs${link === undefined ? "" : `, such as <a href="${link}">…</a>`}`
        : homeWriteV1(params.file, link);
  return [
    "Saved. This save removed the page at /, so / now shows no page: the app answers it with its not-found page.",
    ...homeChoiceLinesV1(place, params.pages),
    params.pages.length > 0
      ? 'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the moved list or what you wrote there. Check that links starting at / reach every other page the request needs.'
      : 'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the page you placed there. Check that / links to the other pages the request needs.',
  ].join("\n");
}
