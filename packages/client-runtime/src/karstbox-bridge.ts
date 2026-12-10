// Editor controls are bound to a fresh launcher generation and this document's bootstrap client.
// A WindowProxy persists across reload, so source/origin checks alone cannot establish freshness.
// hello requests a challenge; ready proves the editor received it; bound opens control delivery.
// Authored code shares the editor's authority.

/** The `type` field of every bridge message. */
export const KARSTBOX_MESSAGE_TYPE = "host-karstbox" as const;

export interface KarstboxDocumentBinding {
  readonly generation: string;
  readonly browserClientId: string;
}

/** An export mode: the exported app's database. */
export type KarstboxExportDatabase = "sqlite" | "postgres";

type KarstboxEditorPayload =
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "reset" | "restart" | "accepted" | "status" | "backup";
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "export";
      /** Absent: the project's default mode. */
      readonly database?: KarstboxExportDatabase;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "telemetry";
      readonly enabled: boolean;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "route";
      readonly path: string;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "delivered";
      readonly outcome: KarstboxDelivery;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "switch";
      readonly starter: string;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "replay";
      readonly replay: string;
      readonly backup: boolean;
      readonly confirmed: boolean;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "resources";
      readonly subscribe: KarstboxResourcesMode | "off";
    };

/**
 * A figure, or why there is none: nothing missing is shown as zero or as an older figure.
 * `unsupported`: the browser lacks the API that measures it (outside Chromium).
 */
export type Figure<T> =
  | { readonly value: T; readonly at: number }
  | {
      readonly missing: FigureMissing;
      readonly detail?: string;
    };

export type FigureMissing = "measuring" | "not-reported" | "unavailable" | "unsupported";

export type PressureLevel = "nominal" | "fair" | "serious" | "critical";

/** One resource sample of the karstbox page (Helm's footer and Resources tab). */
export interface ResourceSampleV1 {
  /** Wall ms the sample was assembled. */
  readonly at: number;
  readonly runtime: "karstbox";
  readonly machine: { readonly pressure: Figure<PressureLevel> };
  /** The page's `performance.memory.jsHeapSizeLimit`, the per-isolate limit. */
  readonly heapLimitBytes: Figure<number>;
  readonly processes: readonly ResourceProcessV1[];
}

export interface ResourceProcessV1 {
  /** `g<generation>:p<pid>` or `...:p<pid>.t<thread>`, or `page`, `sqlite`, `pglite`, `other`. */
  readonly key: string;
  readonly kind: "process" | "thread" | "page" | "other";
  readonly label: string;
  readonly memoryBytes: Figure<number>;
  /**
   * Only in samples taken while the editor watches `tab`: the guest's worst event-loop lateness of
   * its last report, or, for a guest whose report is overdue, a lower bound (`atLeast`).
   * `not-reported` for rows that run no probe (the page, SQLite, PGlite, other).
   */
  readonly late?: Figure<Lateness>;
}

export interface Lateness {
  readonly ms: number;
  readonly atLeast: boolean;
}

/** What an editor subscribes to: the footer's figures, or the Resources tab's every 2 s. */
export type KarstboxResourcesMode = "footer" | "tab";

const MISSING = new Set<string>([
  "measuring",
  "not-reported",
  "unavailable",
  "unsupported",
] satisfies FigureMissing[]);
const PRESSURE_LEVELS = new Set(["nominal", "fair", "serious", "critical"]);
const PROCESS_KINDS = new Set(["process", "thread", "page", "other"]);

/** `value` as an object holding no key outside `keys`, or null: the sample's boundary is closed. */
export function closed(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.keys(value).every((key) => keys.includes(key))
    ? (value as Record<string, unknown>)
    : null;
}

export function parseFigure<T>(
  value: unknown,
  isValue: (raw: unknown) => raw is T,
): Figure<T> | null {
  const figure = closed(value, ["value", "at", "missing", "detail"]);
  if (figure === null) return null;
  if (typeof figure.missing === "string") {
    if (figure.value !== undefined || figure.at !== undefined) return null;
    if (!MISSING.has(figure.missing)) return null;
    if (figure.detail !== undefined && typeof figure.detail !== "string") return null;
    return {
      missing: figure.missing as FigureMissing,
      ...(figure.detail === undefined ? {} : { detail: figure.detail }),
    };
  }
  return isValue(figure.value) &&
    figure.detail === undefined &&
    typeof figure.at === "number" &&
    Number.isFinite(figure.at)
    ? { value: figure.value, at: figure.at }
    : null;
}

const isBytes = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
const isLimit = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isFinite(raw) && raw > 0;
const isPressure = (raw: unknown): raw is PressureLevel =>
  typeof raw === "string" && PRESSURE_LEVELS.has(raw);
const isLateness = (raw: unknown): raw is Lateness => {
  const value = closed(raw, ["ms", "atLeast"]);
  return value !== null && isBytes(value.ms) && typeof value.atLeast === "boolean";
};

/** A sample whose every figure is well formed, or null. */
function parseResourceSample(value: unknown): ResourceSampleV1 | null {
  const raw = closed(value, ["at", "runtime", "machine", "heapLimitBytes", "processes"]);
  if (
    raw === null ||
    typeof raw.at !== "number" ||
    raw.runtime !== "karstbox" ||
    !Array.isArray(raw.processes)
  )
    return null;
  const machine = closed(raw.machine, ["pressure"]);
  if (machine === null) return null;
  const pressure = parseFigure(machine.pressure, isPressure);
  const heapLimitBytes = parseFigure(raw.heapLimitBytes, isLimit);
  if (pressure === null || heapLimitBytes === null) return null;
  const processes: ResourceProcessV1[] = [];
  for (const entry of raw.processes as unknown[]) {
    const row = closed(entry, ["key", "kind", "label", "memoryBytes", "late"]);
    if (row === null) return null;
    const memoryBytes = parseFigure(row.memoryBytes, isBytes);
    const late = row.late === undefined ? undefined : parseFigure(row.late, isLateness);
    if (
      typeof row.key !== "string" ||
      typeof row.label !== "string" ||
      typeof row.kind !== "string" ||
      !PROCESS_KINDS.has(row.kind) ||
      memoryBytes === null ||
      late === null
    )
      return null;
    processes.push({
      key: row.key,
      kind: row.kind as ResourceProcessV1["kind"],
      label: row.label,
      memoryBytes,
      ...(late === undefined ? {} : { late }),
    });
  }
  return { at: raw.at, runtime: "karstbox", machine: { pressure }, heapLimitBytes, processes };
}

/**
 * The editor document's first delivery outcome, which it displays: its release `installed`, a
 * `refused` install or document start (the shell's notice or failure page), or a user-fault boot
 * hold (`held`). A system-fault boot hold is not one: the page shows its failed screen.
 */
export type KarstboxDelivery = "installed" | "refused" | "held";

/** Set on `<html>` by the shell at the first delivery outcome (`project-browser-client.ts`). */
export const KARSTBOX_DELIVERY_ATTRIBUTE = "data-project-delivery";
/** Set on `<html>` with an `installed` mark: the release version of that first delivery. */
export const KARSTBOX_DELIVERY_VERSION_ATTRIBUTE = "data-project-delivery-version";

type KarstboxPagePayload =
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "persist-status";
      readonly persisted: boolean;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "telemetry-status";
      readonly enabled: boolean;
    }
  | ({ readonly type: typeof KARSTBOX_MESSAGE_TYPE } & KarstboxPageReport)
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "navigate";
      readonly path: string;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "starters";
      readonly starters: readonly KarstboxStarter[];
      readonly starter: string;
    }
  | {
      readonly type: typeof KARSTBOX_MESSAGE_TYPE;
      readonly action: "replays";
      readonly replays: readonly KarstboxReplay[];
      readonly replay: string | null;
    };

/** A starter the page offers. */
export interface KarstboxStarter {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

/** A curated replay the page lists (`config.json` `replays`, without its scenario file). */
export interface KarstboxReplay {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** The offered starter its project opens from. */
  readonly starter: string;
  readonly turns: number;
  /** The recorded model. */
  readonly model: string;
  /**
   * The card's picture, an SVG: the page's site path in its `replays` report, its URL on the page
   * origin in `KarstboxPageState` (the editor may run on another origin).
   */
  readonly logo?: string;
}

/** The page's `replays` report, posted on every binding. */
export interface KarstboxReplays {
  /** Empty while the page forces a starter (dogfood `--example`) or lists none. */
  readonly offered: readonly KarstboxReplay[];
  /** The listed replay the running project serves (its record names it), else null. */
  readonly replay: string | null;
}

/** The page's `starters` report, posted on every binding. */
export interface KarstboxStarters {
  readonly offered: readonly KarstboxStarter[];
  /** The recorded starter's name; always one of `offered`. */
  readonly starter: string;
}

/**
 * What the page reports to the editor: a Download app or Download backup result (`message` carries
 * the coded reason), a restart (`crashed` after an unexpected exit), or a finished reset.
 */
export type KarstboxPageReport =
  | { readonly action: "export-status" | "backup-status"; readonly outcome: "downloaded" }
  | {
      readonly action: "export-status" | "backup-status";
      readonly outcome: "failed";
      readonly message: string;
    }
  | { readonly action: "restarted"; readonly crashed: boolean }
  /** A replay load refused before anything changed (its scenario could not be fetched). */
  | { readonly action: "replay-status"; readonly outcome: "failed"; readonly message: string }
  /** The running service loaded replay `replay` in place: no restart, this editor stays. */
  | { readonly action: "replay-status"; readonly outcome: "loaded"; readonly replay: string }
  /** More than replays touched the project and the pick was not confirmed: nothing changed. */
  | { readonly action: "replay-status"; readonly outcome: "refused"; readonly reason: "edited" }
  /** A finished reset; `replay` names the replay a load opened. */
  | { readonly action: "reset-done"; readonly loginLost: boolean; readonly replay?: string };

export type KarstboxPageMessage = KarstboxPagePayload & KarstboxDocumentBinding;

/** Editor-to-page action without a payload. */
export type KarstboxSimpleAction = Extract<
  KarstboxEditorPayload,
  { action: "reset" | "restart" | "accepted" | "status" | "backup" }
>["action"];

/** What the page has reported so far; `null` until it reports. */
export interface KarstboxPageState {
  readonly persisted: boolean | null;
  readonly telemetry: boolean | null;
  readonly starters: KarstboxStarters | null;
  readonly replays: KarstboxReplays | null;
}

/** The slice of `Window` the bridge uses; tests pass a fake. */
export interface KarstboxBridgeWindow {
  readonly parent: KarstboxBridgeParent;
  readonly location?: Location;
  readonly history?: History;
  addEventListener(
    type: "message" | "popstate" | "hashchange" | "pageshow",
    listener: (event: MessageEvent) => void,
  ): void;
  removeEventListener(
    type: "message" | "popstate" | "hashchange" | "pageshow",
    listener: (event: MessageEvent) => void,
  ): void;
}
export interface KarstboxBridgeParent {
  postMessage(message: unknown, targetOrigin: string): void;
}

/**
 * The Settings host: the shell owns the document's bridge and hands it to Settings here, as the
 * Projection host carries its graph loader (`project-browser-settings.ts`).
 */
export interface KarstboxBridgeHostElement extends HTMLElement {
  karstboxBridge?: KarstboxBridge;
}

export interface KarstboxBridge {
  readonly pageOrigin: string;
  post(action: KarstboxSimpleAction): void;
  /** Asks the page to export in `database` mode (absent: the project's default); it reports `export-status`. */
  exportProject(database?: KarstboxExportDatabase): void;
  setTelemetry(enabled: boolean): void;
  /** Asks the page to reset and open `starter`; it finishes with `reset-done`. */
  switchStarter(starter: string): void;
  /**
   * Asks the page to load listed replay `replay`, downloading a backup first when `backup`;
   * `confirmed` when the person confirmed replacing the project. It finishes with `replay-status`
   * `loaded` (in place) or `refused` `edited` (nothing changed), else, by restart, `reset-done`
   * naming the replay or a failed `backup-status` with the project unchanged.
   */
  replay(replay: string, backup: boolean, confirmed: boolean): void;
  /**
   * Tells the page this document's first delivery outcome, now and on every later binding; the
   * page then shows the frame. Only the first outcome counts.
   */
  delivered(outcome: KarstboxDelivery): void;
  state(): KarstboxPageState;
  subscribe(listener: (state: KarstboxPageState) => void): () => void;
  /**
   * Hears each report the page sends this editor, including those sent before the first listener.
   * With `held: false` it hears only reports sent while it listens, and a report no other listener
   * hears still waits for one (Settings, which shows them).
   */
  onReport(
    listener: (report: KarstboxPageReport) => void,
    options?: { readonly held?: boolean },
  ): () => void;
  /**
   * Hears the page's resource samples while watched. The page sends the widest live mode (`tab`
   * over `footer`); it ends the subscription when the binding resets, and the bridge asks again
   * at the next binding. The returned stop sends `off` once nothing watches.
   */
  watchResources(
    mode: KarstboxResourcesMode,
    listener: (sample: ResourceSampleV1) => void,
  ): () => void;
  dispose(): void;
}

/** The exact origin the shell recorded on `<html data-karstbox>`, or `null` when absent or malformed. */
export function readKarstboxPageOrigin(document: Document): string | null {
  const raw = document.documentElement.getAttribute("data-karstbox");
  if (raw === null || raw === "") return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== raw) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The page origin this editor can act on: marked, with a client identity, and framed by that page. */
export function reachableKarstboxPageOrigin(document: Document): string | null {
  const pageOrigin = readKarstboxPageOrigin(document);
  if (pageOrigin === null || readKarstboxBrowserClientId(document) === null) return null;
  const view = document.defaultView;
  return view !== null && view.parent !== view ? pageOrigin : null;
}

function parseStarter(value: unknown): KarstboxStarter | null {
  if (value === null || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  return typeof row.name === "string" &&
    row.name.length > 0 &&
    typeof row.title === "string" &&
    typeof row.description === "string"
    ? { name: row.name, title: row.title, description: row.description }
    : null;
}

/** Site path `path` as its URL on `pageOrigin`, or null when it is not a string or leaves it. */
function pageUrl(path: unknown, pageOrigin: string): string | null {
  if (typeof path !== "string") return null;
  try {
    const url = new URL(path, pageOrigin);
    return url.origin === pageOrigin ? url.href : null;
  } catch {
    return null;
  }
}

/** A listed replay; its `logo` path becomes its URL on `pageOrigin`. */
function parseReplay(value: unknown, pageOrigin: string): KarstboxReplay | null {
  const row = closed(value, ["name", "title", "description", "starter", "turns", "model", "logo"]);
  const logo = row?.logo === undefined ? undefined : pageUrl(row.logo, pageOrigin);
  return row !== null &&
    typeof row.name === "string" &&
    row.name.length > 0 &&
    typeof row.title === "string" &&
    typeof row.description === "string" &&
    typeof row.starter === "string" &&
    typeof row.model === "string" &&
    Number.isSafeInteger(row.turns) &&
    (row.turns as number) > 0 &&
    logo !== null
    ? {
        name: row.name,
        title: row.title,
        description: row.description,
        starter: row.starter,
        turns: row.turns as number,
        model: row.model,
        ...(logo === undefined ? {} : { logo }),
      }
    : null;
}

/** Listed replays with unique names; the served one, when named, among them. */
function parseReplays(value: Record<string, unknown>, pageOrigin: string): KarstboxReplays | null {
  if (!Array.isArray(value.replays)) return null;
  const offered: KarstboxReplay[] = [];
  for (const entry of value.replays as unknown[]) {
    const replay = parseReplay(entry, pageOrigin);
    if (replay === null || offered.some((row) => row.name === replay.name)) return null;
    offered.push(replay);
  }
  const { replay } = value;
  if (
    replay !== null &&
    !(typeof replay === "string" && offered.some((row) => row.name === replay))
  )
    return null;
  return { offered, replay };
}

/** Offered starters with unique names, the recorded one among them. */
function parseStarters(value: Record<string, unknown>): KarstboxStarters | null {
  if (!Array.isArray(value.starters) || value.starters.length === 0) return null;
  const offered: KarstboxStarter[] = [];
  for (const entry of value.starters as unknown[]) {
    const starter = parseStarter(entry);
    if (starter === null || offered.some((row) => row.name === starter.name)) return null;
    offered.push(starter);
  }
  const { starter } = value;
  if (typeof starter !== "string" || !offered.some((row) => row.name === starter)) return null;
  return { offered, starter };
}

function parsePageMessage(data: unknown, pageOrigin: string): KarstboxPageMessage | null {
  if (data === null || typeof data !== "object") return null;
  const value = data as Record<string, unknown>;
  if (
    value.type !== KARSTBOX_MESSAGE_TYPE ||
    typeof value.generation !== "string" ||
    typeof value.browserClientId !== "string"
  )
    return null;
  const binding = {
    type: KARSTBOX_MESSAGE_TYPE,
    generation: value.generation,
    browserClientId: value.browserClientId,
  } as const;
  if (value.action === "restarted" && typeof value.crashed === "boolean")
    return { ...binding, action: "restarted", crashed: value.crashed };
  if (
    value.action === "reset-done" &&
    typeof value.loginLost === "boolean" &&
    (value.replay === undefined || (typeof value.replay === "string" && value.replay !== ""))
  )
    return {
      ...binding,
      action: "reset-done",
      loginLost: value.loginLost,
      ...(value.replay === undefined ? {} : { replay: value.replay }),
    };
  if (value.action === "persist-status" && typeof value.persisted === "boolean") {
    return {
      type: KARSTBOX_MESSAGE_TYPE,
      generation: value.generation,
      browserClientId: value.browserClientId,
      action: "persist-status",
      persisted: value.persisted,
    };
  }
  if (value.action === "telemetry-status" && typeof value.enabled === "boolean") {
    return {
      type: KARSTBOX_MESSAGE_TYPE,
      generation: value.generation,
      browserClientId: value.browserClientId,
      action: "telemetry-status",
      enabled: value.enabled,
    };
  }
  if (value.action === "starters") {
    const starters = parseStarters(value);
    return starters === null
      ? null
      : {
          ...binding,
          action: "starters",
          starters: starters.offered,
          starter: starters.starter,
        };
  }
  if (value.action === "replays") {
    const replays = parseReplays(value, pageOrigin);
    return replays === null
      ? null
      : { ...binding, action: "replays", replays: replays.offered, replay: replays.replay };
  }
  if (value.action === "export-status" || value.action === "backup-status") {
    const { action } = value;
    if (value.outcome === "downloaded") return { ...binding, action, outcome: "downloaded" };
    if (value.outcome === "failed" && typeof value.message === "string")
      return { ...binding, action, outcome: "failed", message: value.message };
  }
  if (value.action === "replay-status") {
    if (value.outcome === "failed" && typeof value.message === "string")
      return { ...binding, action: "replay-status", outcome: "failed", message: value.message };
    if (value.outcome === "loaded" && typeof value.replay === "string" && value.replay !== "")
      return { ...binding, action: "replay-status", outcome: "loaded", replay: value.replay };
    if (value.outcome === "refused" && value.reason === "edited")
      return { ...binding, action: "replay-status", outcome: "refused", reason: "edited" };
  }
  return null;
}

/** The shell only publishes a client identity after strict bootstrap decoding. */
export function readKarstboxBrowserClientId(document: Document): string | null {
  const value = document.documentElement.getAttribute("data-karstbox-client");
  return value !== null && /^pbc1_[0-9a-f]{32}$/u.test(value) ? value : null;
}

export function createKarstboxBridge(options: {
  readonly window: KarstboxBridgeWindow;
  readonly pageOrigin: string;
  readonly browserClientId: string;
}): KarstboxBridge {
  const { window, pageOrigin, browserClientId } = options;
  if (!/^pbc1_[0-9a-f]{32}$/u.test(browserClientId))
    throw new TypeError("karstbox browser client identity is invalid");
  const listeners = new Set<(state: KarstboxPageState) => void>();
  const reportListeners = new Set<(report: KarstboxPageReport) => void>();
  /** The listeners that take held reports: all but `held: false` ones. */
  const heldListeners = new Set<(report: KarstboxPageReport) => void>();
  /**
   * The bridge binds at document start and Settings, which hears reports, mounts after the first
   * delivery. The page forgets a report once posted, so one that arrives before then waits here.
   */
  const heldReports: KarstboxPageReport[] = [];
  let state: KarstboxPageState = {
    persisted: null,
    telemetry: null,
    starters: null,
    replays: null,
  };
  const set = (next: KarstboxPageState): void => {
    state = next;
    for (const listener of [...listeners]) listener(state);
  };
  const framed = (window.parent as unknown) !== (window as unknown);
  let generation: string | undefined;
  let bound = false;
  const resourceWatchers = new Set<{
    readonly mode: KarstboxResourcesMode;
    readonly listener: (sample: ResourceSampleV1) => void;
  }>();
  /** The subscription the page holds for this binding; every binding starts at `off`. */
  let resourcesSent: KarstboxResourcesMode | "off" = "off";
  const syncResources = (): void => {
    let wanted: KarstboxResourcesMode | "off" = "off";
    for (const watcher of resourceWatchers) {
      if (watcher.mode === "tab") wanted = "tab";
      else if (wanted === "off") wanted = "footer";
    }
    if (!bound || wanted === resourcesSent) return;
    resourcesSent = wanted;
    send({ type: KARSTBOX_MESSAGE_TYPE, action: "resources", subscribe: wanted });
  };
  const retiredGenerations = new Set<string>();
  const pending: KarstboxEditorPayload[] = [];
  /**
   * The document's first delivery outcome, once reported. Sent again on every binding: the page
   * re-handshakes on each frame load and drops a report sent under the generation it retired.
   */
  let delivery: KarstboxDelivery | undefined;
  const sendDelivery = (): void => {
    if (delivery !== undefined)
      send({ type: KARSTBOX_MESSAGE_TYPE, action: "delivered", outcome: delivery });
  };
  const send = (message: KarstboxEditorPayload): void => {
    if (!framed) return;
    if (!bound) {
      pending.push(message);
      return;
    }
    window.parent.postMessage({ ...message, generation, browserClientId }, pageOrigin);
  };
  // Observe actual committed URLs, after the shell/Router's existing navigation guard.
  // Child history remains native: its entries already belong to the tab's joint history.
  const path = (): string | undefined =>
    window.location === undefined
      ? undefined
      : window.location.pathname + window.location.search + window.location.hash;
  const announceRoute = (): void => {
    const selected = path();
    if (bound && selected !== undefined)
      send({ type: KARSTBOX_MESSAGE_TYPE, action: "route", path: selected });
  };
  const history = window.history;
  const restoreHistory: (() => void)[] = [];
  if (framed && history !== undefined) {
    for (const key of ["pushState", "replaceState"] as const) {
      const previous = history[key];
      const owned = Object.hasOwn(history, key);
      const observer: History[typeof key] = function (state, unused, url) {
        previous.call(history, state, unused, url);
        announceRoute();
      };
      history[key] = observer;
      restoreHistory.push(() => {
        if (history[key] !== observer) return;
        if (owned) history[key] = previous;
        else delete (history as Partial<History>)[key];
      });
    }
    for (const event of ["popstate", "hashchange", "pageshow"] as const)
      window.addEventListener(event, announceRoute);
  }
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window.parent || event.origin !== pageOrigin) return;
    const value = event.data as Record<string, unknown> | null;
    if (value?.type !== KARSTBOX_MESSAGE_TYPE) return;
    if (
      value.action === "hello-required" &&
      typeof value.helloToken === "string" &&
      value.helloToken.length > 0
    ) {
      window.parent.postMessage(
        {
          type: KARSTBOX_MESSAGE_TYPE,
          action: "hello",
          browserClientId,
          helloToken: value.helloToken,
        },
        pageOrigin,
      );
      return;
    }
    if (
      value.action === "challenge" &&
      value.browserClientId === browserClientId &&
      typeof value.generation === "string" &&
      value.generation.length > 0
    ) {
      if (retiredGenerations.has(value.generation) || value.generation === generation) return;
      if (generation !== undefined) retiredGenerations.add(generation);
      generation = value.generation;
      bound = false;
      resourcesSent = "off";
      set({ persisted: null, telemetry: null, starters: null, replays: null });
      window.parent.postMessage(
        { type: KARSTBOX_MESSAGE_TYPE, action: "ready", generation, browserClientId },
        pageOrigin,
      );
      return;
    }
    if (
      generation === undefined ||
      value.generation !== generation ||
      value.browserClientId !== browserClientId
    )
      return;
    if (value.action === "bound") {
      if (bound) return;
      bound = true;
      announceRoute();
      send({ type: KARSTBOX_MESSAGE_TYPE, action: "status" });
      sendDelivery();
      for (const message of pending.splice(0)) send(message);
      syncResources();
      return;
    }
    if (!bound) return;
    if (value.action === "resources") {
      const sample = parseResourceSample(value.sample);
      if (sample !== null) for (const watcher of [...resourceWatchers]) watcher.listener(sample);
      return;
    }
    if (
      value.action === "navigate" &&
      typeof value.path === "string" &&
      window.location !== undefined
    ) {
      const target = new URL(value.path, window.location.origin);
      if (
        target.origin === window.location.origin &&
        target.pathname + target.search + target.hash === value.path &&
        value.path.startsWith("/") &&
        !value.path.startsWith("//") &&
        path() !== value.path
      ) {
        // Preserve the host's traversal entry. A document replacement reuses the existing
        // project bootstrap and exact-target machinery rather than simulating Router events.
        window.location.replace(target.href);
      }
      return;
    }
    const message = parsePageMessage(value, pageOrigin);
    if (message === null) return;
    if (message.action === "persist-status") set({ ...state, persisted: message.persisted });
    else if (message.action === "telemetry-status") set({ ...state, telemetry: message.enabled });
    else if (message.action === "starters")
      set({ ...state, starters: { offered: message.starters, starter: message.starter } });
    else if (message.action === "replays")
      set({ ...state, replays: { offered: message.replays, replay: message.replay } });
    else if (message.action !== "navigate") {
      const { type: _type, generation: _generation, browserClientId: _client, ...report } = message;
      if (heldListeners.size === 0) heldReports.push(report);
      for (const listener of [...reportListeners]) listener(report);
    }
  };
  window.addEventListener("message", onMessage);
  if (framed)
    window.parent.postMessage(
      { type: KARSTBOX_MESSAGE_TYPE, action: "hello", browserClientId },
      pageOrigin,
    );
  return {
    pageOrigin,
    post: (action) => send({ type: KARSTBOX_MESSAGE_TYPE, action }),
    exportProject: (database) =>
      send({
        type: KARSTBOX_MESSAGE_TYPE,
        action: "export",
        ...(database === undefined ? {} : { database }),
      }),
    setTelemetry: (enabled) => send({ type: KARSTBOX_MESSAGE_TYPE, action: "telemetry", enabled }),
    switchStarter: (starter) => send({ type: KARSTBOX_MESSAGE_TYPE, action: "switch", starter }),
    replay: (replay, backup, confirmed) =>
      send({ type: KARSTBOX_MESSAGE_TYPE, action: "replay", replay, backup, confirmed }),
    delivered(outcome) {
      if (delivery !== undefined) return;
      delivery = outcome;
      // Unbound, the next binding sends it.
      if (bound) sendDelivery();
    },
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onReport(listener, options) {
      reportListeners.add(listener);
      if (options?.held === false)
        return () => {
          reportListeners.delete(listener);
        };
      heldListeners.add(listener);
      // After the caller's synchronous mount, so what shows the report exists.
      if (heldReports.length > 0)
        queueMicrotask(() => {
          for (const report of heldReports.splice(0))
            for (const current of [...heldListeners]) current(report);
        });
      return () => {
        reportListeners.delete(listener);
        heldListeners.delete(listener);
      };
    },
    watchResources(mode, listener) {
      const watcher = { mode, listener };
      resourceWatchers.add(watcher);
      syncResources();
      return () => {
        if (!resourceWatchers.delete(watcher)) return;
        syncResources();
      };
    },
    dispose() {
      window.removeEventListener("message", onMessage);
      resourceWatchers.clear();
      if (history !== undefined)
        for (const event of ["popstate", "hashchange", "pageshow"] as const)
          window.removeEventListener(event, announceRoute);
      for (const restore of restoreHistory) restore();
      listeners.clear();
      reportListeners.clear();
      heldListeners.clear();
      heldReports.length = 0;
      pending.length = 0;
      bound = false;
    },
  };
}

/**
 * Tells the page the shell's first delivery outcome (`KARSTBOX_DELIVERY_ATTRIBUTE`), once: at
 * once when the shell marked it before this editor loaded, otherwise when it marks it. The bridge
 * holds the report until it is bound. Returns the stop.
 */
export function announceFirstDelivery(
  document: Document,
  bridge: Pick<KarstboxBridge, "delivered">,
): () => void {
  const root = document.documentElement;
  const read = (): KarstboxDelivery | undefined => {
    const value = root.getAttribute(KARSTBOX_DELIVERY_ATTRIBUTE);
    return value === "installed" || value === "refused" || value === "held" ? value : undefined;
  };
  const marked = read();
  if (marked !== undefined) {
    bridge.delivered(marked);
    return () => {};
  }
  const Observer = document.defaultView?.MutationObserver;
  if (Observer === undefined) return () => {};
  const observer = new Observer(() => {
    const outcome = read();
    if (outcome === undefined) return;
    observer.disconnect();
    bridge.delivered(outcome);
  });
  observer.observe(root, { attributes: true, attributeFilter: [KARSTBOX_DELIVERY_ATTRIBUTE] });
  return () => observer.disconnect();
}

/**
 * Runs `listener` when a karstbox editor's frame has its first delivery outcome: at the shell's
 * mark, or once the frame's document intersects the viewport, so a start that marks nothing (status
 * `served` or `none`, a disconnected feed) still ends the wait. Without IntersectionObserver only
 * the mark ends it. It runs at once on any other document, on a marked one, and without
 * MutationObserver. Returns the stop.
 */
export function whenFirstDeliveryEnds(document: Document, listener: () => void): () => void {
  const root = document.documentElement;
  if (
    !root.hasAttribute("data-karstbox") ||
    root.hasAttribute(KARSTBOX_DELIVERY_ATTRIBUTE) ||
    typeof MutationObserver !== "function"
  ) {
    listener();
    return () => {};
  }
  let stop = (): void => {};
  const end = (): void => {
    stop();
    listener();
  };
  const marked = new MutationObserver(() => {
    if (root.hasAttribute(KARSTBOX_DELIVERY_ATTRIBUTE)) end();
  });
  marked.observe(root, { attributes: true, attributeFilter: [KARSTBOX_DELIVERY_ATTRIBUTE] });
  const shown =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          if (entries.some((entry) => entry.isIntersecting)) end();
        })
      : undefined;
  shown?.observe(root);
  stop = () => {
    marked.disconnect();
    shown?.disconnect();
  };
  return () => stop();
}

/** Runs `run` in the task after the document's next paint. Returns the stop. */
export function afterNextPaint(view: Window, run: () => void): () => void {
  let timer: number | undefined;
  const frame = view.requestAnimationFrame(() => {
    timer = view.setTimeout(run);
  });
  return () => {
    view.cancelAnimationFrame(frame);
    view.clearTimeout(timer);
  };
}

/**
 * Helm renders nothing a hidden frame cannot show. In a karstbox editor `run` waits for the first
 * delivery (`whenFirstDeliveryEnds`) and then for the next paint, so the application paints first;
 * on any other document it runs at once. Returns the stop.
 */
export function whenHelmMayRender(document: Document, run: () => void): () => void {
  let stopPaint = (): void => {};
  let waited = false;
  const stopWait = whenFirstDeliveryEnds(document, () => {
    const view = document.defaultView;
    if (waited && view !== null) stopPaint = afterNextPaint(view, run);
    else run();
  });
  waited = true;
  return () => {
    stopWait();
    stopPaint();
  };
}

/** Status source shape shared with the history panel's channel. */
export interface AcceptedStatusSource {
  subscribe(
    listener: (status: {
      readonly latest: AcceptedSelector | null;
      /** The served release; only the first status a document reads compares it. */
      readonly served?: {
        readonly selector: AcceptedSelector;
        readonly versionId: string;
      } | null;
    }) => void,
  ): () => void;
}

interface AcceptedSelector {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
}

const selectorKey = (selector: AcceptedSelector): string =>
  `${selector.acceptedRevisionId}/${selector.acceptedRecordId}`;

/**
 * Posts `accepted` once, the first time the history channel's latest accepted revision differs from
 * the first one this editor session observed. Revisions that existed before the session (a reload)
 * do not count. The session's Helm mounts only after the first delivery, so the first status can
 * already hold a change: `deliveredVersion` is the release that delivery installed, and a first
 * status serving another release, or whose latest revision is ahead of what it serves, counts too.
 * Returns the unsubscribe.
 */
export function announceFirstAcceptedChange(
  source: AcceptedStatusSource,
  bridge: Pick<KarstboxBridge, "post">,
  deliveredVersion?: string,
): () => void {
  let baseline: string | null | undefined;
  let announced = false;
  let unsubscribe = (): void => {};
  const announce = (): void => {
    announced = true;
    bridge.post("accepted");
    unsubscribe();
  };
  const stop = source.subscribe((status) => {
    if (announced) return;
    const latest = status.latest === null ? null : selectorKey(status.latest);
    if (baseline === undefined) {
      baseline = latest;
      const { served } = status;
      if (
        deliveredVersion !== undefined &&
        latest !== null &&
        served != null &&
        (served.versionId !== deliveredVersion || selectorKey(served.selector) !== latest)
      )
        announce();
      return;
    }
    if (latest !== null && latest !== baseline) announce();
  });
  unsubscribe = stop;
  if (announced) stop();
  return stop;
}
