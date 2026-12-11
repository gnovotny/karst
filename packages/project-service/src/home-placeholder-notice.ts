/**
 * KST_HOME_PAGE_STILL_PLACEHOLDER: a saved `application_write` added static pages under file pages
 * while `/` still serves the recorded starter's untouched placeholder page (`starterPlaceholders`
 * in `@karst/catalog/starters`, which a page placed at `/` replaces). Only the empty starter has a
 * placeholder, and it is a file-pages project; a `createRouter` starter has none.
 *
 * Pure over what the save already holds: the write's entry results, the saved snapshot's
 * file-page structure and its `/` file's text. Nothing is parsed or read again.
 *
 * The notice prints, per assembly page, the one `assembly.update` that moves it to `/`
 * (`changes.placements`), which keeps its instance, overrides and the assembly's other pages, and
 * ends its old URL. The move of the page that shows what the request's home page shows leads;
 * writing `/` by hand, which keeps every URL, is the exception. The message renders from the
 * repair params alone, so the automatic continuation renders it again without the moves of pages
 * the person named, or naming the page to move when the person's messages contain no page path
 * ({@link homePlaceholderMessageV1}).
 */
import {
  applicationModuleStemV1,
  type ApplicationWriteEntryResultV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { JsonValue } from "@karst/nf-core";
import type { SourceTargetSnapshotV1 } from "./source-target-authoring.js";

/** A page a create of the write made: its URL and file, and its instance, assembly and part. */
interface AddedPage {
  readonly path: string;
  readonly file: string;
  readonly instance?: string;
  readonly assembly?: string;
  readonly part?: string;
}

/** A created instance's root and where it came from. */
interface Created {
  readonly root: string;
  readonly instance?: string;
  readonly assembly?: string;
  readonly part?: string;
}

/** The roots each changed create among `entries` made, recipe entries included. */
function createdRoots(entries: readonly ApplicationWriteEntryResultV1[]): readonly Created[] {
  const roots: Created[] = [];
  const visit = (entry: Omit<ApplicationWriteEntryResultV1, "index" | "expanded">) => {
    if (entry.outcome !== "changed") return;
    if (entry.instance !== undefined)
      roots.push({
        root: entry.instance.root,
        ...(entry.instance.id === undefined ? {} : { instance: entry.instance.id }),
      });
    for (const [part, row] of Object.entries(entry.assembly?.parts ?? {}))
      if ("root" in row)
        roots.push({
          root: row.root,
          ...(row.id === undefined ? {} : { instance: row.id }),
          assembly: entry.assembly!.id,
          part,
        });
  };
  for (const entry of entries) {
    visit(entry);
    for (const expanded of Object.values(entry.expanded ?? {})) visit(expanded);
  }
  return roots;
}

const englishList = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The notice for a saved write whose entry results are `entries`, at the saved snapshot `saved`;
 * undefined unless the project has file pages, a create of the write made a static page other
 * than `/`, and `/`'s page file still holds exactly its starter placeholder's text
 * (`placeholders`, read only then).
 */
export function homePlaceholderNoticeV1(input: {
  readonly entries: readonly ApplicationWriteEntryResultV1[];
  readonly saved: SourceTargetSnapshotV1;
  readonly placeholders: () => ReadonlyMap<string, string>;
}): GateDiagnostic | undefined {
  const routes = input.saved.filePages?.routes;
  if (routes === undefined) return undefined;
  const created = createdRoots(input.entries);
  if (created.length === 0) return undefined;
  const home = routes.find((row) => row.role === "page" && row.fullPath === "/");
  if (home === undefined) return undefined;
  const text = input.placeholders().get(home.file);
  if (
    text === undefined ||
    input.saved.files.find((file) => file.path === home.file)?.source !== text
  )
    return undefined;
  // A root `decl:<module stem>#<name>`; a stem holds no `#`.
  const byStem = new Map<string, Created>();
  for (const row of created)
    if (row.root.startsWith("decl:")) {
      const stem = row.root.slice("decl:".length, row.root.indexOf("#"));
      if (!byStem.has(stem)) byStem.set(stem, row);
    }
  const pages: AddedPage[] = [];
  for (const row of routes) {
    // A URL with a parameter is a record page, never a home page.
    if (row.role !== "page" || row.fullPath === "/" || /[:*]/u.test(row.fullPath)) continue;
    const stem = applicationModuleStemV1(row.file);
    const made = stem === undefined ? undefined : byStem.get(stem);
    if (made === undefined) continue;
    const { root: _root, ...from } = made;
    pages.push({ path: row.fullPath, file: row.file, ...from });
  }
  if (pages.length === 0) return undefined;
  return {
    code: "KST_HOME_PAGE_STILL_PLACEHOLDER",
    fault: "user",
    message: homePlaceholderMessageV1({ file: home.file, pages }),
    repair: {
      id: "place-home-page",
      params: {
        file: home.file,
        pages: pages.map((page) => ({
          path: page.path,
          file: page.file,
          ...(page.instance === undefined ? {} : { instance: page.instance }),
          ...(page.assembly === undefined ? {} : { assembly: page.assembly }),
          ...(page.part === undefined ? {} : { part: page.part }),
        })),
      },
    },
  };
}

/** The notice's `repair.params`: `/`'s page file and the pages the write added. */
export interface HomePlaceholderParamsV1 {
  readonly file: string;
  readonly pages: readonly AddedPage[];
}

const optionalText = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

/** The notice's `repair.params` read back from a tool result; undefined for any other shape. */
export function homePlaceholderParamsV1(value: unknown): HomePlaceholderParamsV1 | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { file, pages } = value as { file?: unknown; pages?: unknown };
  if (typeof file !== "string" || !Array.isArray(pages)) return undefined;
  const read: AddedPage[] = [];
  for (const page of pages as unknown[]) {
    if (typeof page !== "object" || page === null) return undefined;
    const { path, file: pageFile, instance, assembly, part } = page as Record<string, unknown>;
    if (typeof path !== "string" || typeof pageFile !== "string") return undefined;
    if (!optionalText(instance) || !optionalText(assembly) || !optionalText(part)) return undefined;
    read.push({
      path,
      file: pageFile,
      ...(instance === undefined ? {} : { instance }),
      ...(assembly === undefined ? {} : { assembly }),
      ...(part === undefined ? {} : { part }),
    });
  }
  return { file, pages: read };
}

/**
 * The choice of writing `/` by hand as a lowercase clause: the one `source_edit` that writes its
 * page file `file`, with the home page's content and links (`link`, an example URL) to fill in.
 */
export function homeWriteV1(file: string, link: string | undefined): string {
  const write = JSON.stringify({
    files: [
      {
        kind: "write",
        path: file,
        source: "export default function Home() {\n  return <main>…</main>;\n}\n",
      },
    ],
  });
  return `send source_edit ${write}, with what the request's home page shows in place of … and a link to each other page it needs${link === undefined ? "" : `, such as <a href="${link}">…</a>`}`;
}

/**
 * The notice's message. It leads with the move of the page that shows what the request's home
 * page shows, since `/` then lists those records; writing `/` by hand is the exception, printed
 * as the one `source_edit` that does it. `named` holds the URLs of pages the person's messages
 * name, which the automatic continuation reads (`plan-continuation.ts`); those pages get no
 * printed move. `lead` `move`, for person's messages that contain no page path, says which page
 * to move ({@link homeChoiceLinesV1}).
 */
export function homePlaceholderMessageV1(
  params: HomePlaceholderParamsV1,
  named: ReadonlySet<string> = new Set(),
  lead: HomeLeadV1 = "match",
): string {
  const { file, pages } = params;
  const kept = pages.filter((page) => named.has(page.path));
  const movable = pages.flatMap((page) =>
    page.assembly === undefined || page.part === undefined || named.has(page.path)
      ? []
      : [{ path: page.path, assembly: page.assembly, part: page.part }],
  );
  const lines = [
    `Saved. / still shows the starter's empty page (${file}), and this write added ${pages.length === 1 ? "a page" : "pages"} at ${englishList(pages.map((page) => page.path))}.`,
    ...(kept.length === 0
      ? []
      : [
          kept.length === 1
            ? `The request contains the path ${kept[0]!.path}, so ${kept[0]!.path} keeps its URL.`
            : `The request contains the paths ${englishList(kept.map((page) => page.path))}, so ${englishList(kept.map((page) => page.path))} keep their URLs.`,
        ]),
    // Only a notice that has not read the request asks its reader to skip a page whose URL the
    // request gives; with `named`, the continuation has already left those pages out.
    ...homeChoiceLinesV1(
      homeWriteV1(file, pages[0]?.path),
      movable,
      lead,
      lead === "match" && named.size === 0,
    ),
    // After a move / is the moved list, so the Check asks that every page be reachable from /.
    movable.length > 0
      ? 'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows the moved list or what you wrote there. Check that links starting at / reach every other page the request needs.'
      : 'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows what you put there. Check that / links to the other pages the request needs.',
  ];
  return lines.join("\n");
}

/** A page an assembly part holds that a printed `assembly.update` moves to `/`. */
export interface HomeMoveV1 {
  readonly path: string;
  readonly assembly: string;
  readonly part: string;
}

/**
 * How a home-page notice words its lead: `match`, the move of the page that shows what the
 * request's home page shows, or `move`, for a request that contains no page path, the move of the
 * list page of the records it names first.
 */
export type HomeLeadV1 = "match" | "move";

/**
 * A home-page notice's choices, shared by KST_HOME_PAGE_STILL_PLACEHOLDER and
 * KST_HOME_PAGE_REMOVED. The move of one of `movable` to `/` leads, since the page that shows the
 * home page's records is the page `/` needs; it ends that page's old URL, so with `guard`, for a
 * notice that has not read the request, the reader skips a page whose URL the request gives.
 * `place` (a lowercase
 * clause, no final stop) puts a page at `/` by hand and keeps every URL: the exception, for a home
 * page none of `movable` shows. Both come before the printed writes, since a reader acts on the
 * first instruction it meets. Each printed write has a `For <path>:` line before it.
 */
export function homeChoiceLinesV1(
  place: string,
  movable: readonly HomeMoveV1[],
  lead: HomeLeadV1 = "match",
  guard = lead === "match",
): string[] {
  if (movable.length === 0) return [`${place[0]!.toUpperCase()}${place.slice(1)}.`];
  const moves = movable.flatMap((page) => {
    const operations: JsonValue = [
      {
        kind: "assembly.update",
        id: page.assembly,
        changes: { placements: { [page.part]: { kind: "route", routePath: "/" } } },
      },
    ];
    return [`For ${page.path}:`, JSON.stringify({ operations })];
  });
  const stays = "the collection's records and the assembly's other pages stay";
  const one = movable.length === 1 ? movable[0]!.path : undefined;
  const list = englishList(movable.map((page) => page.path));
  const send =
    one !== undefined
      ? `send the update below exactly as printed, as one application_write. It moves ${one} to /, so ${one} stops serving; ${stays}.`
      : `send the update printed for that page, exactly as printed, as one application_write; send only that one, since / holds one page. It moves that page to /, so its old path stops serving; ${stays}.`;
  const first =
    lead === "move"
      ? one !== undefined
        ? `The request contains no page's path, so put ${one} at /: ${send}`
        : `The request contains no page's path, so put at / the list page of the records the request names first: ${send}`
      : one !== undefined
        ? `If ${one} shows what the request's home page (/) shows${guard ? ` and the request does not give the URL ${one}` : ""}, ${send}`
        : `Find the page among ${list} that shows what the request's home page (/) shows${guard ? " and whose URL the request does not give" : ""}, and ${send}`;
  const instead =
    one !== undefined
      ? guard
        ? "Only if not"
        : `Only if ${one} does not show it`
      : guard
        ? "Only if no page fits that"
        : `Only if none of ${list} shows it`;
  return [
    first,
    `${instead}, do this instead: ${place}; ${one === undefined ? "every page" : one} then keeps its URL.`,
    ...moves,
  ];
}
