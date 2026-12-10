// Route settings: `route.json` beside `classifier.json` (native `.karst/state/`, the persisted Pi profile
// in karstbox). It holds the project route and the per-conversation overrides; resolution,
// including the default of an unset project route, is in `route.ts`.
import {
  ClassifierStoreError,
  exactKeys,
  parseJson,
  readFramedFile,
  replaceOwnerOnly,
  serializeByPath,
  type ClassifierFileLocation,
} from "./files.js";

export const ROUTE_SETTINGS_FILE = "route.json";
export const ROUTES = ["agent", "classifier-then-agent", "classifier-only"] as const;
export type Route = (typeof ROUTES)[number];
export const MAX_SESSION_ROUTES = 512;
const MAX_SESSION_ID_LENGTH = 256;
const SETTINGS_FORMAT = 1 as const;
const SETTINGS_MAX_BYTES = 262_144;
const LABEL = "the saved route settings";

export interface RouteSettings {
  /** The project route; null is the default (see `route.ts`). */
  readonly route: Route | null;
  /** Per-session route overrides, by session id. */
  readonly sessionRoutes: Readonly<Record<string, Route>>;
}

export const DEFAULT_ROUTE_SETTINGS: RouteSettings = Object.freeze({
  route: null,
  sessionRoutes: Object.freeze({}),
});

export interface RouteSettingsStore {
  /** The saved settings, or the defaults when the file is absent. */
  read(): Promise<RouteSettings>;
  /**
   * Read, apply `fn`, validate and write, serialized per file within this process, so concurrent
   * updates (Settings, session routes) never lose each other's changes.
   */
  update(fn: (current: RouteSettings) => RouteSettings): Promise<void>;
}

export function isRoute(value: unknown): value is Route {
  return typeof value === "string" && (ROUTES as readonly string[]).includes(value);
}

function validated(value: Record<string, unknown>): RouteSettings {
  const { route, sessionRoutes } = value;
  if (
    (route !== null && !isRoute(route)) ||
    typeof sessionRoutes !== "object" ||
    sessionRoutes === null ||
    Array.isArray(sessionRoutes)
  )
    throw new ClassifierStoreError(
      "invalid-setting",
      `${LABEL} have an invalid route or session route table`,
    );
  const entries = Object.entries(sessionRoutes);
  if (entries.length > MAX_SESSION_ROUTES)
    throw new ClassifierStoreError(
      "too-many-session-routes",
      `at most ${MAX_SESSION_ROUTES} session routes can be saved; remove some first`,
    );
  for (const [id, sessionRoute] of entries) {
    if (id === "" || id.length > MAX_SESSION_ID_LENGTH || !isRoute(sessionRoute))
      throw new ClassifierStoreError("invalid-setting", `${LABEL} have an invalid session route`);
  }
  // fromEntries defines own properties, so a "__proto__" id is kept as data, never dropped.
  const routes = Object.fromEntries(entries) as Record<string, Route>;
  return Object.freeze({ route, sessionRoutes: Object.freeze(routes) });
}

export function createRouteSettingsStore(location: ClassifierFileLocation): RouteSettingsStore {
  const read = async (): Promise<RouteSettings> => {
    const source = await readFramedFile(location, LABEL, SETTINGS_MAX_BYTES);
    if (source === null) return DEFAULT_ROUTE_SETTINGS;
    const value = parseJson(source, LABEL);
    if (!exactKeys(value, ["format", "route", "sessionRoutes"]) || value.format !== SETTINGS_FORMAT)
      throw new ClassifierStoreError("malformed", `${LABEL} are malformed or unsupported`);
    return validated(value);
  };
  return Object.freeze({
    read,
    update(fn: (current: RouteSettings) => RouteSettings) {
      return serializeByPath(location.path, async () => {
        const own = validated({ ...fn(await read()) } as Record<string, unknown>);
        await replaceOwnerOnly(
          location,
          `${JSON.stringify({ format: SETTINGS_FORMAT, ...own })}\n`,
        );
      });
    },
  });
}
