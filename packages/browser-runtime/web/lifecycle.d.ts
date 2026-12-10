import type { EditorMessage, PageMessage, PageReply } from "./bridge.js";
import type { PageDiagnostic } from "./codes.js";

export const RUNTIME_LOCK: string;
export const HANDOFF_CHANNEL: string;
export const CRASH_WINDOW_MS: number;
export const DELIVERY_POLL_MS: number;
export const CUT_READ_EXIT_MS: number;
export const CONTROL_REOPEN_MS: number;
export const FRAME_LOAD_WAIT_MS: number;
/** The service's replay control route, which takes a `load` in place. */
export const PROJECT_REPLAY_PATH: string;

/** A starter the page offers: the picker shows its title and description. */
export interface OfferedStarter {
  readonly name: string;
  readonly title: string;
  readonly description: string;
}

/** A curated replay the page lists (`config.json` `replays`); Helm hears it without `file`. */
export interface ListedReplay {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** An offered starter: the replay's project opens from it. */
  readonly starter: string;
  readonly turns: number;
  /** The recorded model (`source.model`). */
  readonly model: string;
  /** The scenario's site-absolute path, fetched at each start of the replay's project. */
  readonly file: string;
  /** The card's picture, an `.svg` site-absolute path beneath `/host/replays/`; Helm hears it. */
  readonly logo?: string;
}

export interface KarstboxConfig {
  readonly imageVersion: string;
  readonly previewOrigin: string;
  readonly originMode: "single" | "separate";
  readonly imageBase: string;
  readonly runtimeUrl?: string;
  readonly network?: unknown;
  /** Whether the site has the photo route (`photo-route.ts`); a start asks it for a key. */
  readonly photoSearch: boolean;
  readonly projectName: string;
  readonly debug: boolean;
  /** In name order. */
  readonly starters: readonly OfferedStarter[];
  /** What a new project opens without `?starter=`, and the picker's preselected starter; offered. */
  readonly defaultStarter: string;
  /** Opened over any project of another starter, without the picker (dogfood `--example`). */
  readonly forceStarter?: string;
  /** The deploy's git commit; a backup's manifest names it. */
  readonly sourceCommit?: string;
  /** The curated replays; empty when `config.json` lists none. */
  readonly replays: readonly ListedReplay[];
}
export function parseKarstboxConfig(value: unknown, pageOrigin: string): KarstboxConfig;
export function offersStarter(config: Pick<KarstboxConfig, "starters">, name: string): boolean;
/** The listed replay `name` a load may open; none while a starter is forced. */
export function listedReplay(
  config: Pick<KarstboxConfig, "replays" | "forceStarter">,
  name: string,
): ListedReplay | undefined;

export type OpeningDecision =
  | { readonly kind: "replace"; readonly starter: string; readonly announce: boolean }
  | { readonly kind: "refuse"; readonly error: unknown }
  | { readonly kind: "offer"; readonly starter: string; readonly asked: string }
  | { readonly kind: "open"; readonly starter: string };
export function openingDecision(options: {
  readonly config: Pick<KarstboxConfig, "starters" | "defaultStarter" | "forceStarter">;
  /** The project record, the read's refusal, or null without a record. */
  readonly record:
    | { readonly starter: string; readonly replay?: string }
    | { readonly error: unknown }
    | null;
  readonly requested: string | undefined;
}): OpeningDecision;

export interface CrashPolicy {
  next(now: number): "restart" | "stop";
  clear(): void;
}
export function createCrashPolicy(windowMs?: number): CrashPolicy;

export interface LockManagerLike {
  request(
    name: string,
    options: { mode: "exclusive"; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<unknown>;
}
export interface RuntimeLock {
  readonly held: boolean;
  tryAcquire(): Promise<boolean>;
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}
export function createRuntimeLock(locks: LockManagerLike, name?: string): RuntimeLock;

/**
 * The registered preview route `onPreviewRouted` passes, or the start result, which carries the
 * same: the lifecycle hands it to `preview.mount` without reading it.
 */
export type PreviewRoute = unknown;

export interface StartResult {
  readonly exited: Promise<{
    readonly exitCode?: number;
    readonly reason?: string;
    readonly code?: string;
  }>;
}
export type ExportResult =
  | {
      readonly ok: true;
      readonly files: ReadonlyMap<string, Uint8Array>;
      readonly teardownFailed?: boolean;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface LifecycleSupervisor {
  readonly teardownFailed: boolean;
  start(options: {
    starter: string;
    imageVersion: string;
    previewOrigin: string;
    originMode: "single" | "separate";
    imageBase: string;
    network?: unknown;
    photoSearch: boolean;
    /** The replay file a replay's project starts with: `{ scenario, options }`. */
    replay?: { readonly scenario: unknown; readonly options: Readonly<Record<string, unknown>> };
    onEvent(event: { type: string; stage?: string; text?: string }): void;
    /** Once, when the preview route is registered and while `start` is pending (`RuntimeSupervisor`). */
    onPreviewRouted?(route: PreviewRoute): void;
  }): Promise<StartResult>;
  stop(): Promise<void>;
  /** One request to the running service process's serving (port 3000); throws when none runs. */
  request(request: Request): Promise<Response>;
  /** The running service process's eject; refused without one. */
  exportProject(options: {
    name: string;
    database?: "sqlite" | "postgres";
    runtimeUrl?: string;
  }): Promise<ExportResult>;
  kill(): Promise<void>;
  /**
   * The service process's control status (`karst inspect`): read by a start until the project's first delivery
   * outcome. Throws when no runtime runs.
   */
  inspect(): Promise<
    | { readonly ok: true; readonly service: "starting" }
    | {
        readonly ok: true;
        readonly service: "running";
        readonly status: { readonly delivery: LifecycleDeliveryStatus };
      }
    | {
        readonly ok: false;
        readonly code: string;
        readonly message: string;
        /** The read was cut short: the service process may have exited. */
        readonly interrupted?: true;
        /**
         * The error reply's `reason` (KST_AUTHORING_STOPPED's: `stopped`, `restarting`, ...), or
         * `no-channel`: the live service process's published control channel is closed.
         */
        readonly reason?: string;
      }
  >;
}

/** The control status `delivery` arms a start distinguishes. */
export type LifecycleDeliveryStatus =
  | { readonly kind: "none" | "pending" | "served"; readonly stage?: string }
  | {
      readonly kind: "held";
      readonly stage: string;
      readonly diagnostic: {
        readonly code: string;
        readonly fault: "user" | "system";
        readonly message: string;
        readonly repair?: {
          readonly id: string;
          readonly params: Readonly<Record<string, unknown>>;
        };
      };
    };

export interface LifecycleState {
  readonly screen:
    | "choosing"
    | "switching"
    | "starting"
    | "running"
    | "other-tab"
    | "waiting"
    | "moved"
    | "failed"
    | "stopped"
    | "resetting"
    | "backing-up"
    | "reset-failed";
  readonly diagnostic?: PageDiagnostic;
  readonly cause?: PageDiagnostic;
  /** A failure screen whose code equals the failure screen before it: Try again repeated it. */
  readonly repeated?: boolean;
  readonly stage?: string;
  readonly teardownFailed?: boolean;
  /** What the screen reports beside its actions: a reset or restart in progress, a backup result, a reset that did not run. */
  readonly report?: string;
  /** `choosing`: the offered starters and the preselected one. */
  readonly starters?: readonly OfferedStarter[];
  readonly selected?: string;
  /** `switching`: the offered starter `?starter=` named. */
  readonly starter?: OfferedStarter;
}

export interface LifecycleDependencies {
  readonly config: KarstboxConfig;
  readonly supervisor: LifecycleSupervisor;
  readonly lock: RuntimeLock;
  readonly channel: {
    postMessage(message: unknown): void;
    addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  };
  readonly stores: {
    waitForRelease(): Promise<unknown>;
    /** Whether an earlier Reset did not complete; no runtime starts while it did not. */
    resetPending(): Promise<boolean>;
    reset(): Promise<{ loginLost: boolean }>;
    /** The project record, or null without one; throws KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `starter-record-unreadable`. */
    readProject(): Promise<{ readonly starter: string; readonly replay?: string } | null>;
    /** Writes the record naming `starter`, and `replay` for a load, whole. */
    writeProject(record: { readonly starter: string; readonly replay?: string }): Promise<void>;
  };
  /** Fetches a listed replay's scenario file (`ListedReplay.file`). */
  readonly replays: { scenario(file: string): Promise<unknown> };
  /** The `?starter=` the page was opened with, read once. */
  readonly requestedStarter?: string;
  readonly storage: { persist(): Promise<boolean>; persisted(): Promise<boolean> };
  readonly exporter: {
    archive(files: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array>;
    offer(bytes: Uint8Array): void;
  };
  /** Builds the project backup from storage (`buildProjectBackup`) and offers its download. */
  readonly backup: {
    build(options: {
      starter: string | null;
    }): Promise<{ readonly name: string; readonly bytes: Uint8Array }>;
    offer(name: string, bytes: Uint8Array): void;
  };
  /** `mount` runs once per start, at the route's registration; `unmount` removes the frame. */
  readonly preview: {
    mount(route: PreviewRoute): void;
    /** Settles when the mounted frame's document has loaded. */
    loaded(): Promise<void>;
    unmount(): void;
    /** Moves the tab's address to `/`, where the next mounted frame opens (a replaced project). */
    home(): void;
  };
  readonly editor: { post(message: PageMessage): unknown };
  readonly telemetry: { enabled(): boolean; set(enabled: boolean): void };
  readonly render: (state: LifecycleState) => void;
  readonly reload: () => void;
  /** Reloads after `imageReloadDelay` (`page-launch.js`) for a file of the image that did not answer; false when spent. */
  readonly imageReload: () => boolean;
  /** True when the site no longer serves this page's build or its image (a redeploy); asked once a start failed. */
  readonly siteRetired: () => Promise<boolean>;
  readonly now: () => number;
}

export class KarstboxLifecycle {
  constructor(deps: LifecycleDependencies);
  readonly state: LifecycleState;
  open(): Promise<void>;
  useHere(): Promise<void>;
  restart(): Promise<void>;
  reset(): Promise<void>;
  /** The picker's Open. An unoffered name, or another screen, changes nothing. */
  choose(starter: string): Promise<void>;
  /** The `switching` screen's Switch or Keep my project. On another screen it changes nothing. */
  answerSwitch(answer: "switch" | "keep"): Promise<void>;
  /** The editor's switch. An unoffered name changes nothing. */
  switchStarter(starter: string): Promise<void>;
  /**
   * The editor's replay load: fetches the scenario (a failed fetch tells `reply` `replay-status`
   * `failed` and changes nothing), backs up when asked (a failed backup restarts the project
   * unchanged), then loads it in the running service when the record's starter is the replay's
   * (`replay-status` `loaded`, or `refused` `edited` without `confirmed`), else replaces the project
   * with the replay's starter and records the replay. An unlisted name, or any load while a starter
   * is forced, changes nothing. `client` is the asking editor's bound Helm client id.
   */
  loadReplay(
    replay: string,
    backup: boolean,
    reply?: PageReply,
    options?: { readonly confirmed?: boolean; readonly client?: string },
  ): Promise<void>;
  /**
   * Download app: the running project's eject. `reply` reports the result to the editor that asked;
   * `database` absent exports the project's default mode. A stopped project reports `failed`.
   */
  exportProject(reply?: PageReply, database?: "sqlite" | "postgres"): Promise<void>;
  /** Download backup: a running project stops for it and starts again. */
  downloadBackup(reply?: PageReply): Promise<void>;
  onEditorMessage(message: EditorMessage, reply?: PageReply, client?: string): Promise<void>;
  crashForTest(): Promise<void>;
  outputForTest(): { readonly stdout: string; readonly stderr: string };
}
