/**
 * Links to record pages and list pages. The host publishes the running revision's record
 * routes (collection → full path patterns such as `/people/:id`) and list routes (collection → the
 * full paths of leaf page routes declaring `info: { list: collection }` without parameters), both
 * in route order from the native route rows, in one realm-global registry; `recordHref` and
 * `listHref` read it. A collection with several pages links to the one nearest the current
 * location (`nearestRoute`).
 *
 * Why a realm registry and not a Solid context: SSR renders each server route level in its own
 * native Frame, and a server component reads only context provided inside it. The server registry
 * answers per render (the render's own image); the browser registry holds the document's live
 * revision and notifies on each successor, so links update without remounting.
 *
 * Registry shape (`karst.record-routes.v1`, shared with `@karst/client-compiler`):
 * `{ revision: 1, current: ReadonlyMap<string, readonly string[]> | undefined,
 * lists?: ReadonlyMap<string, readonly string[]>, listeners: Set<() => void> }`.
 */
import { createSignal } from "solid-js";
import { recordSlug } from "../logic/record-slug";

const REGISTRY = Symbol.for("karst.record-routes.v1");

interface RecordRoutesRegistryV1 {
  readonly revision: 1;
  readonly current: ReadonlyMap<string, readonly string[]> | undefined;
  readonly lists?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly listeners: Set<() => void>;
}

function registry(): RecordRoutesRegistryV1 {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const existing = realm[REGISTRY] as RecordRoutesRegistryV1 | undefined;
  if (existing !== undefined) return existing;
  const created: RecordRoutesRegistryV1 = { revision: 1, current: undefined, listeners: new Set() };
  realm[REGISTRY] = created;
  return created;
}

/** Tracks registry changes inside the reading computation; created once per catalog instance. */
let tracked: (() => number) | undefined;

/** The registry, read so that the enclosing tracked scope follows its changes. */
function trackedRegistry(): RecordRoutesRegistryV1 {
  const routes = registry();
  if (tracked === undefined) {
    const [read, write] = createSignal(0, { ownedWrite: true });
    routes.listeners.add(() => write((epoch) => epoch + 1));
    tracked = read;
  }
  tracked();
  return routes;
}

/** A path's segments, without empty ones from leading, trailing or doubled slashes. */
function segments(path: string): string[] {
  return path.split("/").filter((segment) => segment.length > 0);
}

/**
 * The route among `paths` (in route order) whose leading segments match the most leading segments
 * of `from`, a location pathname; a `:param` or `*` segment matches any segment. Ties and an
 * absent `from` pick the first. Example: from `/issues-2/abc`, `/issues-2/:id` (2 segments) wins
 * over `/issues/:id` (0).
 */
function nearestRoute(
  paths: readonly string[] | undefined,
  from: string | undefined,
): string | undefined {
  if (paths === undefined || paths.length < 2 || from === undefined) return paths?.[0];
  const location = segments(from);
  let best = paths[0];
  let bestShared = -1;
  for (const path of paths) {
    const pattern = segments(path);
    let shared = 0;
    while (
      shared < pattern.length &&
      shared < location.length &&
      (/^[:*]/u.test(pattern[shared]!) || pattern[shared] === location[shared])
    )
      shared += 1;
    if (shared > bestShared) {
      best = path;
      bestShared = shared;
    }
  }
  return best;
}

/** A record page pattern's one `:name` segment, the parameter a link fills. */
function patternParam(pattern: string): string | undefined {
  return segments(pattern)
    .find((segment) => segment.startsWith(":"))
    ?.slice(1);
}

/**
 * The value `record` gives `param`: an id fills only `:id`; a row fills `:id` with its id and any
 * other parameter with the `recordSlug` of its member of that name (`:title` from "Banana bread"
 * is `banana-bread`), none when that slug is empty.
 */
function paramValue(
  record: string | number | Readonly<Record<string, unknown>>,
  param: string | undefined,
): string | undefined {
  const value =
    typeof record === "object" ? record[param ?? ""] : param === "id" ? record : undefined;
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const filled = param === "id" ? value : recordSlug(value);
  return filled === "" ? undefined : filled;
}

/**
 * The href of `record`'s page in `collection`, or `undefined` when the running revision has no
 * record page for it. `record` is the record's id, or the record itself: a record page's one
 * parameter is `:id` or a unique text field such as `:title` (`/recipes/:title`), and the link
 * fills it with the `recordSlug` of that field's value (`/recipes/banana-bread`), URL-encoded. An
 * id alone fills only `:id` pages, and a record whose value has no slug has no link there. With several record pages it can
 * fill, `from` (the current location's pathname) picks the one sharing the most leading segments
 * with it; without `from`, or on a tie, the first in route order. Read inside a tracked scope, the
 * href follows successor revisions that add, move or remove the record route.
 */
export function recordHref(
  collection: string,
  record: string | number | Readonly<Record<string, unknown>>,
  from?: string,
): string | undefined {
  const filled = trackedRegistry()
    .current?.get(collection)
    ?.filter((pattern) => paramValue(record, patternParam(pattern)) !== undefined);
  const pattern = nearestRoute(filled, from);
  if (pattern === undefined) return undefined;
  const param = patternParam(pattern);
  const value = encodeURIComponent(paramValue(record, param)!);
  return pattern
    .split("/")
    .map((segment) => (segment === `:${param}` ? value : segment))
    .join("/");
}

/**
 * The href of `collection`'s list page, or `undefined` when the running revision has none: a leaf
 * route with a component whose `info.list` is that collection and whose full path has no
 * parameter. With several, `from` picks as in `recordHref`. Read inside a tracked scope, it
 * follows successor revisions that add, move or remove that route.
 */
export function listHref(collection: string, from?: string): string | undefined {
  return nearestRoute(trackedRegistry().lists?.get(collection), from);
}
