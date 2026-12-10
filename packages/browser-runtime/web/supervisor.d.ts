export interface SupervisorStart {
  /** The starter whose bundle (`starter-bundle/<starter>/`) the start fetches: the project record's. */
  readonly starter: string;
  readonly imageVersion: string;
  /** This page's own origin in `single` mode, another one in `separate` mode (`boot-invalid` otherwise). */
  readonly previewOrigin: string;
  /** Default `single`. */
  readonly originMode?: "single" | "separate";
  readonly imageBase?: string;
  readonly measurement?: boolean;
  /**
   * Harness journeys only, with `measurement`: the measurement preload's `KARST_WORK_MEASURE`
   * names (a work sink in the service process and its authoring thread).
   */
  readonly measure?: readonly string[];
  /**
   * Harness journeys only: the service process's `KARST_BOUNDARY_MODE`. Absent, the service
   * process runs its default, `worker` (authoring in a guest thread); `direct` runs both sides on
   * its main thread.
   */
  readonly boundaryMode?: "direct" | "worker";
  /** A CommonJS program `spawnDriver()` launches beside the service process (discovery journeys' agent client). */
  readonly driver?: string;
  /**
   * The page's guest network relays, `{ http?, wisp?: { url, hosts? } }` (`sandboxNetworkPolicy`).
   * With one, the `fetch` of subscription hosts goes over a relay, and Node sockets over `wisp`
   * (`[HUMAN]` 2026-10-04, second ruling); without one, they have no route. Another shape is refused with KST_BROWSER_RUNTIME_SUPERVISOR_FAILED
   * `network-unsupported` before anything starts.
   */
  readonly network?: unknown;
  /**
   * Ask the site's photo route, while the image loads, whether it has a key; the agent has photo
   * search in this run only if it answered so. Absent or false asks nothing.
   */
  readonly photoSearch?: boolean;
  /**
   * Harness journeys only: replacement text for existing starter files (project-relative paths),
   * written before the service process starts. A path that names no starter file refuses the launch.
   */
  readonly workspaceFiles?: Readonly<Record<string, string>>;
  /**
   * The project's replay file's value (`{scenario, options?}`), written as JSON to
   * `/workspace/.karst/state/replay.json` before the service process starts. `/workspace` is
   * memory, so a start that replays passes it every time; the service checks it.
   */
  readonly replay?: unknown;
  /**
   * `stage`, the service process's `stdout`/`stderr`, its `exit`, the runtime's events (`RuntimeEvent`) and
   * `diagnostic` (a storage-backed folder's KST_BROWSER_STORAGE_QUOTA_EXCEEDED/KST_STORAGE_FOLDER_UNAVAILABLE, `StorageFolderDiagnostic`).
   */
  readonly onEvent?: (event: { readonly type: string } & Record<string, unknown>) => void;
  /**
   * Called once, when the preview route is first registered with the preview origin's Service
   * Worker and while `start` is still pending (before the service process's `control:` line). Not
   * called when the start was stopped or failed first. The frame it makes may load while the service
   * is not serving yet.
   */
  readonly onPreviewRouted?: (route: PreviewRoute) => void;
}

/** The registered preview route: its URL and a frame for it. */
export interface PreviewRoute {
  readonly previewUrl: string;
  /** The preview frame. */
  createIframe(options?: {
    readonly title?: string;
    readonly className?: string;
    readonly sandbox?: readonly string[] | false;
  }): HTMLIFrameElement;
}

/**
 * The start failure for a `preview-error`: KST_BROWSER_RUNTIME_SUPERVISOR_FAILED `launch-failed`,
 * marked `imageFileUnavailable` when the preview Service Worker's script did not load.
 */
export function previewStartFailure(
  event: Extract<import("./preview.js").PreviewEvent, { type: "preview-error" }>,
): Error;

export class RuntimeSupervisor {
  /**
   * Loads and mounts the image and the storage-backed folders, starts the service process, and resolves once the service process
   * printed its `control:` readiness line and the preview route is registered with the preview
   * origin's Service Worker. Rejects with `BrowserRuntimeBootError` (KST_BROWSER_RUNTIME_SUPERVISOR_FAILED: `process-exit` with
   * the service process's coded refusal as `cause.code`, `boot-timeout` past the image's readiness bound, or
   * `launch-failed`, also when `stop()` arrives first), and with `StorageFolderError` when a
   * folder is held by another runtime or its storage cannot be opened.
   */
  start(options: SupervisorStart): Promise<
    PreviewRoute & {
      readonly processId: number;
      readonly controlPath: string;
      readonly imageVersion: string;
      readonly timings: Readonly<Record<string, number>>;
      readonly exited: Promise<{
        readonly exitCode: number | undefined;
        readonly signal: string | null;
        readonly reason: "exited" | "signaled";
        readonly code?: string;
      }>;
    }
  >;
  /** True after a failed teardown; `start` and export then refuse. */
  readonly teardownFailed: boolean;
  /** SIGKILL to the running service process; its exit takes the ordinary path. */
  kill(): Promise<void>;
  /** Launches `start`'s `driver` beside the service process with the service process's environment; piped stdio. */
  spawnDriver(): Promise<{
    readonly pid: number;
    readonly stdin: WritableStream<Uint8Array>;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stderr: ReadableStream<Uint8Array>;
    readonly exited: Promise<{ readonly code: number | null; readonly signal: string | null }>;
  }>;
  /** One request to the service process's serving (`127.0.0.1:3000`), sent by the page as the preview forwarder does. */
  request(request: Request, options?: { readonly signal?: AbortSignal }): Promise<Response>;
  /**
   * `inspect` over the service process's control channel (`karst inspect`'s request): the service process's control status,
   * `starting` while its service has not started, or a coded refusal. Waits only for the service process to publish
   * its channel or exit; rejects KST_BROWSER_RUNTIME_SUPERVISOR_FAILED when no runtime runs.
   */
  inspect(): Promise<
    | { readonly ok: true; readonly service: "running"; readonly status: Record<string, unknown> }
    | { readonly ok: true; readonly service: "starting" }
    | {
        readonly ok: false;
        readonly code: string;
        readonly message: string;
        readonly interrupted?: true;
        /** `no-channel`: the process lives and its published control channel is closed. */
        readonly reason?: string;
      }
  >;
  /** `karst eject --native` streamed from the running service process's control channel; refused without one. */
  exportProject(options: {
    readonly name?: string;
    /** The exported app's database; absent, the project's default. */
    readonly database?: "sqlite" | "postgres";
    readonly runtimeUrl?: string;
  }): Promise<
    | {
        readonly ok: true;
        readonly files: ReadonlyMap<string, Uint8Array>;
        readonly acceptedRevisionId: string;
        readonly acceptedRecordId: string;
      }
    | { readonly ok: false; readonly code: string; readonly message: string }
  >;

  /** Resolves once nothing of the current start or run survives (§7); rejects `teardown-failed` otherwise. */
  stop(): Promise<void>;
  readonly output: { readonly stdout: string; readonly stderr: string };
  /** The running runtime's monitor face (`RuntimeGuests`); undefined while none runs or one is closing. */
  runningGuests(): import("./runtime.js").RuntimeGuests | undefined;
}
