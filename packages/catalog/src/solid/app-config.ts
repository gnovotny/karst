/**
 * The app's metadata for catalog code. The project's entry calls `provideApp(app)` with the value
 * of `src/app-config.ts`; `pageTitle` and `AppNav` read the recorded name, and `AppNav` its
 * tagline, footer and navigation layout.
 *
 * A realm-global record, as the record-route registry (`record-routes.ts`) and for the same reason:
 * a Solid context does not cross SSR's per-level native Frames. The browser record holds the
 * value; a write notifies each catalog instance, whose readers follow it in place. A render realm
 * (`@karst/client-compiler` `server/ui-render.ts`) makes `current` answer per render and gives a
 * write no listeners: several images render in one realm, and a server render writes no signal.
 *
 * Record shape (`karst.app-config.v1`, shared with `@karst/client-compiler`):
 * `{ revision: 1, current: AppConfig | undefined, listeners: Set<() => void> }`.
 */
import { createSignal } from "solid-js";

/** The type of `src/app-config.ts`'s `app`. Every field is optional; an unset one shows nothing. */
export type AppConfig = {
  /** The app's display name: the nav title, the suffix of page titles and the default title. */
  readonly name?: string;
  /** The default document title, when it differs from `name`. */
  readonly title?: string;
  /** The document's `<meta name="description">`. */
  readonly description?: string;
  /** A short line under the name in `AppNav`. */
  readonly tagline?: string;
  /** A line at the foot of `AppNav`, such as a copyright. */
  readonly footer?: string;
  /** Where `AppNav` puts the navigation when it sets no `layout`; `sidebar` when unset. */
  readonly navLayout?: "sidebar" | "header" | "header-sidebar";
};

const RECORD = Symbol.for("karst.app-config.v1");

interface AppRecordV1 {
  readonly revision: 1;
  current: AppConfig | undefined;
  readonly listeners: Set<() => void>;
}

function record(): AppRecordV1 {
  const realm = globalThis as Record<PropertyKey, unknown>;
  const existing = realm[RECORD] as AppRecordV1 | undefined;
  if (existing !== undefined) return existing;
  const created: AppRecordV1 = { revision: 1, current: undefined, listeners: new Set() };
  realm[RECORD] = created;
  return created;
}

/** Tracks record writes inside the reading computation; created once per catalog instance. */
let tracked: (() => number) | undefined;

/** The recorded app, read so that the enclosing tracked scope follows a later `provideApp`. */
function trackedApp(): AppConfig | undefined {
  const app = record();
  if (tracked === undefined) {
    const [read, write] = createSignal(0, { ownedWrite: true });
    app.listeners.add(() => write((epoch) => epoch + 1));
    tracked = read;
  }
  tracked();
  return app.current;
}

/** Record the app's metadata for catalog code; the entry calls it in its body. */
export function provideApp(app: AppConfig): void {
  const target = record();
  if (target.current === app) return;
  target.current = app;
  for (const listener of target.listeners) listener();
}

/** The recorded app's name; `undefined` when none is recorded or it is empty. */
export function appName(): string | undefined {
  return appText("name");
}

/** The recorded app's text field `field`; `undefined` when none is recorded or it is empty. */
export function appText(field: "name" | "tagline" | "footer"): string | undefined {
  const text = trackedApp()?.[field];
  return text === "" ? undefined : text;
}

/** The recorded app's navigation layout; `undefined` when none is recorded. */
export function appNavLayout(): AppConfig["navLayout"] {
  return trackedApp()?.navLayout;
}

/**
 * A page's document title: `"<page> - <name>"`, or `page` when no name is recorded. Read inside a
 * tracked scope it follows a later `provideApp`.
 */
export function pageTitle(page: string): string {
  const name = appName();
  return name === undefined ? page : `${page} - ${name}`;
}
