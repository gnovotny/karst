/**
 * Where a page fill goes in a file-pages project (`routing.pages: "files"`): the route file of its
 * URL, which the fill writes as a new module with a default export. A static URL takes its folder's
 * `index` (`/books` → `src/routes/books/index.tsx`), so a later page under it never turns the page
 * into a layout; a URL ending in a parameter takes a file (`/books/:id` → `src/routes/books/[id].tsx`)
 * unless its folder already holds route files. A derived URL is numbered past the route files and
 * the paths `claimed` (`/books-2`); a URL a route file already takes, given explicitly, refuses
 * naming that file, and the jsx placement into its default-exported component for a template that
 * takes one, unless that file is an untouched starter placeholder, which the page replaces.
 */
import {
  fileRouteModuleFactsV1,
  nativeFactsViewV1,
  nativeFileRouteConfigObjectV1,
  routeFileOfPathV1,
  routePathFromFileV1,
  type NormFile,
} from "@karst/nf-transform";
import {
  nfFileRoutePageRowsV1,
  routeFullPathV1,
  routeMatchPathV1,
  type NfRouteRefV1,
} from "@karst/nf-transform/nf-operations";
import {
  declarationLocalNames,
  forEachChild,
  moduleStatements,
  nodeAtPath,
  type NormNode,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import { collectionRoutePathV1 } from "@karst/authoring-surface/generated-paths";
import {
  Arrow,
  Block,
  Call,
  ComponentDecl,
  Element,
  Ident,
  ImportDecl,
  MethodProp,
  ObjectLit,
  Prop,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

export type FilePageTargetV1 =
  | {
      readonly kind: "file";
      readonly file: string;
      readonly fullPath: string;
      /** The route path relative to the parent, numbered when its derived path was taken. */
      readonly routePath: string;
      /** A derived URL that was numbered: the route file that took it. */
      readonly numbered?: { readonly fullPath: string; readonly file: string };
      /** The file was a starter placeholder or an emptied module (`replaceable`): the page is written in its place. */
      readonly replaces?: true;
    }
  | {
      readonly kind: "refused";
      readonly message: string;
      /** The request field to change. */
      readonly field: "routePath" | "parent";
      /** The page file to edit or move instead. */
      readonly file?: string;
      /**
       * The taken page file's default-exported component, when the page's template takes a jsx
       * placement (`jsx`), which puts the page in it.
       */
      readonly component?: string;
      /** The taken page is a saved assembly's page part: the update that moves it to a free URL. */
      readonly move?: AssemblyPageMoveV1;
      /** After `move`, the update that swaps the two pages (`update` with `changesPart`). */
      readonly swap?: AssemblyPageMoveV1;
    };

/**
 * An assembly page part (`filePageTargetV1`'s `assemblyPart`): its assembly `id` and `part` key,
 * and, for an assembly an earlier entry of the batch creates, that entry's operation `index` and
 * requested `placements`, or `unsaved` when that entry's placements cannot be changed so (a
 * recipe's entry, or one a folded update changes). `collection` is the page instance's literal
 * `collection` fill, which an unlisted page's route info does not name.
 */
export interface AssemblyPagePartV1 {
  readonly id: string;
  readonly part: string;
  readonly collection?: string;
  readonly unsaved?: true;
  readonly entry?: {
    readonly index: number;
    readonly placements: Readonly<Record<string, unknown>>;
  };
}

/**
 * The create a page part belongs to (`filePageTargetV1`'s `sameEntry`): the part's key, the
 * create's placements as the request gave them (absent when that entry cannot be changed so: a
 * recipe wrote it, or a folded update changes them), and the page files its earlier parts take,
 * each with its part key, route path, and `derived` when no `routePath` gave that path.
 */
export interface SameEntryPagesV1 {
  readonly part: string;
  readonly placements?: Readonly<Record<string, unknown>>;
  readonly pages: ReadonlyMap<
    string,
    { readonly part: string; readonly routePath: string; readonly derived: boolean }
  >;
}

/** The `assembly.update` that moves page part `part` of assembly `id` to `routePath`. */
export interface AssemblyPageMoveV1 {
  readonly kind: "assembly.update";
  readonly id: string;
  readonly changes: {
    /** The moved part's route, and, for a swap within the update's assembly, the update's own. */
    readonly placements?: Readonly<Record<string, unknown>>;
    /** For a resend of the refused update, its other changes as sent. */
    readonly [change: string]: unknown;
  };
}

const EXTENSION = /\.[cm]?[jt]sx?$/u;
const stem = (path: string): string => path.replace(EXTENSION, "");

/**
 * Whether a fill of the template whose prepared table is `table` is a page that a file-pages
 * project writes at its route file: a component template that is not a layout.
 */
export const filePageTemplateV1 = (table: {
  readonly nf: { readonly kind: string };
  readonly page?: { readonly kind: string };
}): boolean => table.nf.kind === "ComponentDecl" && table.page?.kind !== "layout";

/**
 * The route file of a page at `routePath` (relative to `parent`, a layout page file), numbered when
 * `derived`. `claimed` holds every module path that exists or that an earlier fill of the request
 * creates, and `requested` the page files those earlier fills create, by full path; the caller adds
 * the result's file to both. A page file serving the URL, or the module at its route file, that
 * `replaceable` holds (a starter placeholder still byte-identical to the starter's, or a module an
 * earlier entry of the batch emptied) is the result, with `replaces`. `jsx`: the
 * page's template takes a jsx placement, which a refusal of a taken URL then names.
 * `assemblyPart`: the assembly page part whose root is a page file's default-exported component,
 * read only for a refusal of a taken URL without `parent`, which then moves that page to its
 * collection's URL (the list's, or the record's under it), numbered past the taken ones: by the
 * `assembly.update` it names for a saved assembly, or, for one an earlier entry of the batch
 * creates, by the change of that entry's placements it names. `update`: the page is an assembly
 * update's move, planned against the batch's starting text as the printed move is, so the move goes
 * in a write of its own before it. `sameEntry`: the create this page is
 * a part of; a refusal of a URL one of its earlier parts takes names that part and the placements
 * that move it under `/admin`, numbered past taken URLs.
 */
export function filePageTargetV1(input: {
  readonly routing: RoutingConfigurationV1;
  readonly files: readonly NormFile[];
  readonly claimed: ReadonlySet<string>;
  readonly requested: ReadonlyMap<string, string>;
  readonly routePath: string;
  readonly derived: boolean;
  readonly parent?: NfRouteRefV1;
  readonly replaceable?: (file: string) => boolean;
  readonly jsx?: boolean;
  readonly assemblyPart?: (file: string, component: string) => AssemblyPagePartV1 | undefined;
  /**
   * The refused page is part `part` of assembly `id`'s update, moving out of `leaves`, its current
   * URL, or turned on (`leaves` is `""`); `changes` is the update's `changes` as sent, which a
   * printed resend keeps but for its placements. A page of another assembly on the URL gets a
   * move printed as a write of its own before the update: `before`, the batch's starting files,
   * still serves `leaves` then, so that move is numbered past those pages too. A page of the same
   * assembly moves in the same update instead, to `leaves`, or for a part turned on to its
   * collection's URL: an update vacates every moved part's page file before placing any. When
   * the update also changes that page's part (`changesPart`), which so cannot move in it, two
   * writes keep the URL served between them: the update with `part` left where it is (turned on
   * at that collection URL), then a placements-only update that swaps the two pages.
   */
  readonly update?: {
    readonly before: readonly NormFile[];
    readonly id: string;
    readonly part: string;
    readonly changes: Readonly<Record<string, unknown>>;
    readonly leaves: string;
    readonly changesPart: (part: string) => boolean;
  };
  readonly sameEntry?: SameEntryPagesV1;
}): FilePageTargetV1 {
  const { routing, files, claimed, requested, derived, parent, replaceable } = input;
  const rows = nfFileRoutePageRowsV1(files, routing);
  let folder = routing.directory;
  let parentPath = "";
  if (parent !== undefined) {
    const layout = rows.find(
      (row) =>
        row.role === "layout" && row.file === parent.path && row.fullPath === parent.fullPath,
    );
    if (layout === undefined)
      return {
        kind: "refused",
        field: "parent",
        message: `${parent.fullPath} in ${parent.path} is not a layout page file; a page nests under a layout file by its folder`,
      };
    folder = stem(layout.file);
    parentPath = layout.fullPath;
  }
  const folded = new Set([...claimed].map((path) => path.toLowerCase()));
  const hasFolder = (base: string) =>
    [...folded].some((path) => path.startsWith(`${base.toLowerCase()}/`));
  const fileOf = (path: string): string => {
    const segments = path.split("/").filter(Boolean);
    if (segments.length === 0) return `${folder}/index.tsx`;
    const base = `${folder}${routeFileOfPathV1(path)}`;
    return `${/^[:*]/u.test(segments.at(-1)!) && !hasFolder(base) ? base : `${base}/index`}.tsx`;
  };
  const pages = new Map(
    rows.filter((row) => row.role === "page").map((row) => [routeMatchPathV1(row.fullPath), row]),
  );
  /** The page file that serves `path`, or the claimed module (a route file too) its file collides with. */
  const takenBy = (path: string): string | undefined => {
    const row = pages.get(routeMatchPathV1(routeFullPathV1(parentPath, path)));
    if (row !== undefined) return row.file;
    const file = stem(fileOf(path));
    return [".ts", ".tsx"]
      .map((extension) => `${file}${extension}`)
      .find((candidate) => folded.has(candidate.toLowerCase()));
  };
  /**
   * The move of the assembly page part whose root is `component` of page file `file`, served at
   * `fullPath`, to its collection's URL (`info.list`'s, or `info.record`'s, else the part's own
   * `collection` fill for an unlisted page such as CRUD's readOnly), keeping the URL
   * parameters `fullPath` ends in and numbered past the taken URLs: `held`, and the URL `to`.
   * Undefined for a page no assembly part holds, one under a parameter, or one whose collection
   * the page does not name.
   */
  const pageMove = (
    file: string,
    held: AssemblyPagePartV1 | undefined,
    fullPath: string,
  ): { readonly held: AssemblyPagePartV1; readonly to: string } | undefined => {
    const module = files.find((row) => row.path === file);
    if (held === undefined || module === undefined) return undefined;
    const info = filePageRouteV1(files, module);
    const collection = (info.list ?? info.record)?.value ?? held.collection;
    // The parameters a move keeps: the trailing segments of a record page, none above them.
    const at = fullPath.search(/\/[:*]/u);
    const params = at < 0 ? "" : fullPath.slice(at);
    if (
      collection === undefined ||
      (params !== "" &&
        params
          .slice(1)
          .split("/")
          .some((segment) => !/^[:*]/u.test(segment)))
    )
      return undefined;
    const base = collectionRoutePathV1(collection);
    const before =
      input.update === undefined
        ? undefined
        : new Set(
            nfFileRoutePageRowsV1(input.update.before, routing)
              .filter((row) => row.role === "page")
              .map((row) => routeMatchPathV1(row.fullPath)),
          );
    const taken = (path: string) =>
      takenBy(path) !== undefined ||
      before?.has(routeMatchPathV1(routeFullPathV1(parentPath, path))) === true;
    let to = `${base}${params}`;
    for (let number = 2; taken(to); number += 1) to = `${base}-${number}${params}`;
    return { held, to };
  };
  let path = input.routePath;
  const first = takenBy(path);
  let numbered: { readonly fullPath: string; readonly file: string } | undefined;
  if (first !== undefined) {
    const fullPath = routeFullPathV1(parentPath, path);
    if (
      replaceable?.(first) === true &&
      !requested.has(first) &&
      (pages.get(routeMatchPathV1(fullPath))?.file === first || first === fileOf(path))
    )
      return { kind: "file", file: first, fullPath, routePath: path, replaces: true };
    const slash = /^[:*]/u.test(path) ? 0 : path.search(/\/[:*]/u);
    if (!derived || slash === 0 || /^\/?$/u.test(path)) {
      // An earlier part of the same create takes the URL; its route file is not written yet.
      const sibling = input.sameEntry?.pages.get(first);
      if (sibling !== undefined) {
        const { part, placements } = input.sameEntry!;
        // `operations[0]` names the refused entry; the batch renames it to the request's index.
        const at = "operations[0]";
        const taking = sibling.derived
          ? `with no routePath given, ${sibling.part} goes to ${fullPath}`
          : `${at}.placements.${sibling.part} puts it at ${fullPath}`;
        const head = `route ${fullPath} is taken by the ${sibling.part} page that ${at} also creates: ${taking}`;
        // A recipe's create, or one a folded update changes, cannot take other placements.
        if (placements === undefined)
          return {
            kind: "refused",
            field: "routePath",
            message: `${head}; give the new page another routePath`,
          };
        // The sibling moves under `/admin` (`/admin-2` …), clear of taken URLs and of a page file
        // at the prefix itself, which the moved page would turn into a layout. The URLs are read
        // under this page's parent.
        const leaves = [
          ...rows.filter((row) => row.role === "page").map((row) => row.file),
          ...requested.keys(),
        ];
        const leafAt = (prefix: string) =>
          leaves.some((file) => stem(file) === `${folder}${prefix}`);
        const under = (prefix: string) =>
          sibling.routePath === "/" ? prefix : `${prefix}${sibling.routePath}`;
        let prefix = "/admin";
        for (let number = 2; takenBy(under(prefix)) !== undefined || leafAt(prefix); number += 1)
          prefix = `/admin-${number}`;
        // A route file path given for the moved part would name its old file.
        const { path: _file, ...kept } = (placements[sibling.part] ?? {}) as {
          readonly path?: unknown;
        };
        const changed = {
          ...placements,
          [sibling.part]: { ...kept, kind: "route", routePath: under(prefix) },
        };
        return {
          kind: "refused",
          field: "routePath",
          message: `${head}. Nothing is saved yet, so fix it inside this write. To put ${part} at ${fullPath}, set ${at}.placements to ${JSON.stringify(changed)} and send all the operations again in the same order, changing nothing else. Otherwise: give ${at}.placements.${part} another routePath. Check: the status is "saved" and app_observe on ${fullPath} shows the ${part} page.`,
        };
      }
      const component = defaultComponentOf(files, first);
      const part =
        parent === undefined && component !== undefined
          ? input.assemblyPart?.(first, component)
          : undefined;
      const refused = { kind: "refused", field: "routePath", file: first } as const;
      // A page file an earlier entry of the write creates cannot be edited or placed into first.
      if (part?.unsaved === true)
        return {
          ...refused,
          message: `route ${fullPath} is taken by ${first}, a page an earlier entry of this write creates; give the new page another routePath`,
        };
      const served = pages.get(routeMatchPathV1(fullPath))?.fullPath ?? fullPath;
      // The URL parameters a page reads, which a move keeps.
      const parameters = (url: string) =>
        url
          .split("/")
          .filter((segment) => /^[:*]/u.test(segment))
          .join("/");
      // A page of the updated assembly swaps into the URL the moved part leaves, or, from a part
      // the update turns on, moves to its collection's URL: in the same update, or, when the update
      // changes that page's part, in a second one.
      const update = input.update;
      const own =
        update !== undefined &&
        part !== undefined &&
        part.id === update.id &&
        part.entry === undefined &&
        (update.leaves === "" || parameters(update.leaves) === parameters(served));
      const swap = own && !update.changesPart(part.part);
      const moved =
        own && update.leaves !== ""
          ? { held: part, to: update.leaves }
          : pageMove(first, part, served);
      const rest =
        component === undefined
          ? `edit ${first}, or give the page another routePath`
          : input.jsx === true
            ? `to show the page there, place it in that page's component with placement ${JSON.stringify(jsxPlacementOf(first, component))}, or give the page another routePath`
            : `give the page another routePath, or edit ${component} in ${first} to show what ${fullPath} needs`;
      if (moved === undefined)
        return {
          ...refused,
          ...(component === undefined || input.jsx !== true ? {} : { component }),
          message: `route ${fullPath} is taken by ${first}; ${rest}`,
        };
      const { held, to } = moved;
      const check = `Check: the status is "saved" and app_observe on ${fullPath} shows what you put there.`;
      // A page an earlier entry of the batch creates is not saved: no assembly.update finds it and
      // no edit of its file can come first, so that entry's placements are what change.
      if (held.entry !== undefined) {
        const placements = {
          ...held.entry.placements,
          [held.part]: { kind: "route", routePath: to },
        };
        return {
          ...refused,
          message: `route ${fullPath} is taken by ${first}, the ${held.part} page that entry ${held.entry.index} of operations creates in this write. Nothing is saved yet, so fix it inside this write. To put the new page at ${fullPath}, set the placements of entry ${held.entry.index} to ${JSON.stringify(placements)} and send all the operations again in the same order, changing nothing else. Otherwise: give the new page another routePath. ${check}`,
        };
      }
      const move: AssemblyPageMoveV1 = {
        kind: "assembly.update",
        id: held.id,
        changes: { placements: { [held.part]: { kind: "route", routePath: to } } },
      };
      const head = `route ${fullPath} is taken by ${first}, the ${held.part} page (${component}) of assembly ${held.id}.`;
      const keeps = "The move keeps the records and the assembly's other pages.";
      if (own) {
        const sent = (update.changes.placements ?? {}) as Readonly<Record<string, unknown>>;
        const at = { kind: "route", routePath: to };
        if (swap) {
          const placements = { ...sent, [held.part]: at };
          return {
            ...refused,
            ...(input.jsx !== true ? {} : { component }),
            move: {
              kind: "assembly.update",
              id: held.id,
              changes: { ...update.changes, placements },
            },
            message: `${head} If ${fullPath} should show this page instead of that page, move that page to ${to}${update.leaves === "" ? "" : ", the URL this page leaves,"} in the same update: send this operation again with its changes.placements set to ${JSON.stringify(placements)}. ${keeps} Otherwise: ${rest}. ${check}`,
          };
        }
        // That page's part changes in this update, so it moves in a second one, which swaps the
        // two pages: between the writes each URL keeps its page.
        const { [update.part]: _held, ...others } = sent;
        const placements = update.leaves === "" ? { ...sent, [update.part]: at } : others;
        const { placements: _placements, ...changes } = update.changes;
        const first: AssemblyPageMoveV1 = {
          kind: "assembly.update",
          id: held.id,
          changes: { ...changes, ...(Object.keys(placements).length === 0 ? {} : { placements }) },
        };
        const swapping: AssemblyPageMoveV1 = {
          kind: "assembly.update",
          id: held.id,
          changes: { placements: { [update.part]: sent[update.part], [held.part]: at } },
        };
        const stays =
          update.leaves === ""
            ? `with changes.placements.${update.part} set to ${JSON.stringify(at)}`
            : `without changes.placements.${update.part}`;
        return {
          ...refused,
          ...(input.jsx !== true ? {} : { component }),
          move: first,
          swap: swapping,
          message: `${head} This update also changes ${held.part}, so it cannot move in it. If ${fullPath} should show this page instead of that page, send two writes; ${fullPath} keeps a page between them. First this operation ${stays}: send ${JSON.stringify({ operations: [first] })} as one application_write. Then swap the two pages: send ${JSON.stringify({ operations: [swapping] })} as one application_write. ${keeps} Otherwise: ${rest}. ${check}`,
        };
      }
      return {
        ...refused,
        ...(input.jsx !== true ? {} : { component }),
        move,
        message:
          input.update !== undefined
            ? `${head} If ${fullPath} should show this page instead of that page, first move that page to ${to}: send ${JSON.stringify({ operations: [move] })} as one application_write, then send this operation again. ${keeps} Otherwise: ${rest}. ${check}`
            : `${head} To put the new page at ${fullPath}, move that page to ${to} in the same call: put ${JSON.stringify(move)} in operations right before this operation, so the list reads [<that update>, <this operation, unchanged>]. ${keeps} Otherwise: ${rest}. ${check}`,
      };
    }
    numbered = { fullPath, file: first };
    for (let number = 2; takenBy(path) !== undefined; number += 1)
      path =
        slash < 0
          ? `${input.routePath}-${number}`
          : `${input.routePath.slice(0, slash)}-${number}${input.routePath.slice(slash)}`;
  }
  const file = fileOf(path);
  const fullPath = routeFullPathV1(parentPath, path);
  // A page file at a folder the new file goes in, saved or created earlier in the request, would
  // become that folder's layout, and its URL would stop matching a page.
  const leaves = [
    ...rows.filter((row) => row.role === "page"),
    ...[...requested].map(([file, fullPath]) => ({ file, fullPath })),
  ];
  for (let at = file.lastIndexOf("/"); at > routing.directory.length;) {
    const folderPath = file.slice(0, at);
    const leaf = leaves.find((row) => stem(row.file) === folderPath);
    if (leaf !== undefined) {
      const moveTo = `${folderPath}/index${leaf.file.slice(folderPath.length)}`;
      return {
        kind: "refused",
        field: "routePath",
        file: leaf.file,
        message: `${file} would make ${leaf.file} its layout, and ${leaf.fullPath} would lose its page; move ${leaf.file} to ${moveTo} first`,
      };
    }
    at = folderPath.lastIndexOf("/");
  }
  return {
    kind: "file",
    file,
    fullPath,
    routePath: path,
    ...(numbered === undefined ? {} : { numbered }),
  };
}

/** The name of the component the module at `path` declares and exports by default. */
function defaultComponentOf(files: readonly NormFile[], path: string): string | undefined {
  const module = files.find((file) => file.path === path);
  for (const node of module === undefined ? [] : moduleStatements(module.nf))
    if (ComponentDecl.is(node) && node.defaultExport === true) return ComponentDecl.name(node);
  return undefined;
}

/** The `instance.create` placement that renders a page last inside `component` of page file `file`. */
export function jsxPlacementOf(file: string, component: string) {
  return {
    kind: "jsx",
    parent: { kind: "component", path: file, name: component },
    placement: { kind: "last" },
  } as const;
}

/**
 * The route path of the page file `file` relative to the folder of `parent` (a layout page file),
 * or to the route directory without one, as `filePageTargetV1` takes it back to `file`:
 * `src/routes/books/[id].tsx` → `/books/:id`. Undefined for a file outside that folder. A page
 * placed again goes to its stored file this way, not to a URL derived and numbered again.
 */
export function filePageRoutePathV1(
  routing: RoutingConfigurationV1,
  file: string,
  parent?: Pick<NfRouteRefV1, "path">,
): string | undefined {
  const folder = parent === undefined ? routing.directory : stem(parent.path);
  return file.startsWith(`${folder}/`)
    ? routePathFromFileV1(stem(file.slice(folder.length)))
    : undefined;
}

/** A string literal member of a page file's `route.info`: its value and node, which a collection change rewrites. */
export interface FilePageInfoMemberV1 {
  readonly value: string;
  readonly id: string;
  /** The module holding the literal and its child-index path from the module root. */
  readonly path: string;
  readonly occurrence: readonly number[];
}

/**
 * A page file's `route` export as the catalog edits it: the index of the page file's own
 * `const route` statement, when it declares one, and each of `info.record` and `info.list`
 * given as a string literal (the last member of a key is the effective one). `unread` marks one
 * whose `info` the catalog cannot rewrite: a form Router admission does not read, an `info` that
 * is not an object literal of keyed members, or a `record` or `list` that is not a string literal.
 */
export interface FilePageRouteV1 {
  readonly statement?: number;
  readonly unread?: true;
  readonly record?: FilePageInfoMemberV1;
  readonly list?: FilePageInfoMemberV1;
}

/**
 * A filled page under file pages: the page file whose default export is `root`, its full path
 * and role, and its route export, as Router admission finds it (`nativeFileRouteConfigObjectV1`);
 * `route` is absent without one. Undefined outside a file-pages project, or when `root` is no page
 * file's default export.
 */
export interface FilePageOfRootV1 {
  readonly file: string;
  readonly fullPath: string;
  readonly role: "page" | "layout";
  readonly route?: FilePageRouteV1;
}

export function filePageOfRootV1(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
  root: { readonly path: string; readonly declaration: NormNode },
): FilePageOfRootV1 | undefined {
  if (routing?.pages !== "files" || root.declaration.defaultExport !== true) return undefined;
  const row = nfFileRoutePageRowsV1(files, routing).find((page) => page.file === root.path);
  const module = files.find((file) => file.path === root.path);
  if (row === undefined || module === undefined) return undefined;
  const modules = new Map(files.map((file) => [file.path, file.nf]));
  const project = { moduleAt: (path: string) => modules.get(path) as never };
  const config =
    fileRouteModuleFactsV1(project, routing, module.path, module.nf)?.roles?.config === true;
  const route = config ? filePageRouteV1(files, module) : undefined;
  return {
    file: row.file,
    fullPath: row.fullPath,
    role: row.role,
    ...(route === undefined ? {} : { route }),
  };
}

/** The key of an object member; none for a spread. */
const keyOf = (member: NormNode): string | undefined =>
  Prop.is(member) ? Prop.key(member) : MethodProp.is(member) ? MethodProp.key(member) : undefined;

/** The `route` export of page module `module`; see `FilePageOfRootV1.route`. */
function filePageRouteV1(files: readonly NormFile[], module: NormFile): FilePageRouteV1 {
  const view = nativeFactsViewV1({
    files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const found = nativeFileRouteConfigObjectV1(view, module.path, true);
  // The page file's own `const route`, which removing the page removes.
  const own =
    found.kind === "object" && found.path === module.path
      ? found.statement
      : moduleStatements(module.nf).findIndex((node) => {
          if (!VarDecl.is(node) || node.exported !== true) return false;
          const target = VarDecl.target(node);
          return Ident.is(target) && Ident.name(target) === "route";
        });
  const statement = own < 0 ? {} : { statement: own };
  const unread = { ...statement, unread: true as const };
  if (found.kind === "unread") return unread;
  if (found.kind === "none") return statement;
  const holder = view.moduleAt(found.path)!;
  const last = (object: NormNode, key: string): number =>
    ObjectLit.is(object) ? ObjectLit.properties(object).map(keyOf).lastIndexOf(key) : -1;
  const object = nodeAtPath(holder, found.occurrence)!;
  const infoAt = last(object, "info");
  if (infoAt < 0) return statement;
  const infoProp = ObjectLit.property(object as never, infoAt) as NormNode;
  if (!Prop.is(infoProp)) return unread;
  const info = Prop.value(infoProp) as NormNode;
  if (
    !ObjectLit.is(info) ||
    ObjectLit.properties(info).some((member) => keyOf(member) === undefined)
  )
    return unread;
  const members: { record?: FilePageInfoMemberV1; list?: FilePageInfoMemberV1 } = {};
  for (const key of ["record", "list"] as const) {
    const at = last(info, key);
    if (at < 0) continue;
    const member = ObjectLit.property(info as never, at) as NormNode;
    const value = Prop.is(member) ? (Prop.value(member) as NormNode) : undefined;
    if (value === undefined || !StrLit.is(value)) return unread;
    members[key] = {
      value: StrLit.value(value),
      id: value.id,
      path: found.path,
      occurrence: [...found.occurrence, infoAt, Prop.slots.value, at, Prop.slots.value],
    };
  }
  return { ...statement, ...members };
}

/**
 * Where a file-pages project's layout goes: the body of the one arrow function a `<Router>`
 * element holds as its child, where `Router` is a module-level `createRouter(…)` const (from
 * `@solidjs/router`), declared in the element's module or imported from another:
 * `<Router>{(props) => props.children}</Router>`. `module` is the element's module, `node` the
 * body expression with its child-index path, and `names` every identifier, tag, module
 * declaration and import binding the module names, which a name it imports must avoid. Undefined unless exactly one such body exists and it
 * is an expression, not a block.
 */
export interface FilePagesRenderPropV1 {
  readonly module: string;
  readonly node: NormNode;
  readonly occurrence: readonly number[];
  readonly names: ReadonlySet<string>;
}

export function filePagesRenderPropV1(
  files: readonly NormFile[],
): FilePagesRenderPropV1 | undefined {
  // `path#name` of each module-level `createRouter(…)` const.
  const routers = new Set<string>();
  for (const file of files) {
    const creators = new Set(
      file.imports
        .filter((row) => row.specifier === "@solidjs/router" && row.imported === "createRouter")
        .map((row) => row.local),
    );
    if (creators.size === 0) continue;
    for (const statement of moduleStatements(file.nf)) {
      if (!VarDecl.is(statement)) continue;
      const target = VarDecl.target(statement);
      const init = VarDecl.init(statement);
      if (!Ident.is(target) || init === undefined || !Call.is(init)) continue;
      const callee = Call.callee(init);
      if (Ident.is(callee) && creators.has(Ident.name(callee)))
        routers.add(`${file.path}#${Ident.name(target)}`);
    }
  }
  if (routers.size === 0) return undefined;
  const found: Omit<FilePagesRenderPropV1, "names">[] = [];
  let names: Set<string> | undefined;
  for (const file of files) {
    // The router consts this module's tags name, by local name.
    const locals = new Set(
      [...routers]
        .filter((key) => key.startsWith(`${file.path}#`))
        .map((key) => key.slice(file.path.length + 1)),
    );
    for (const statement of moduleStatements(file.nf)) {
      if (!ImportDecl.is(statement) || ImportDecl.targetKind(statement) !== "project") continue;
      for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
        if (
          routers.has(
            `${ImportDecl.target(statement)}#${ImportDecl.bindingImported(statement, at)}`,
          )
        )
          locals.add(ImportDecl.bindingLocal(statement, at));
    }
    if (locals.size === 0) continue;
    const before = found.length;
    const visit = (node: NormNode, at: readonly number[]): void => {
      if (Element.is(node) && locals.has(Element.tag(node)))
        Element.content(node).forEach((child, index) => {
          if (!Arrow.is(child)) return;
          const body = Arrow.body(child) as NormNode;
          found.push({
            module: file.path,
            node: body,
            occurrence: Block.is(body)
              ? []
              : [...at, Element.contentChildSlot(node, index), Arrow.slots.body],
          });
        });
      forEachChild(node, (child: NormNode, index: number) => visit(child, [...at, index]));
    };
    moduleStatements(file.nf).forEach((statement, index) => visit(statement, [index]));
    if (found.length > before) {
      // Every identifier, tag, module declaration and import binding the module names.
      const spelled = new Set<string>();
      const visitNames = (node: NormNode): void => {
        if (Ident.is(node)) spelled.add(Ident.name(node));
        if (Element.is(node)) spelled.add(Element.tag(node));
        forEachChild(node, visitNames);
      };
      for (const statement of moduleStatements(file.nf)) {
        visitNames(statement);
        for (const name of declarationLocalNames(statement)) spelled.add(name);
        if (ImportDecl.is(statement))
          for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
            spelled.add(ImportDecl.bindingLocal(statement, at));
      }
      names = spelled;
    }
  }
  return found.length === 1 && found[0]!.occurrence.length > 0
    ? { ...found[0]!, names: names! }
    : undefined;
}
