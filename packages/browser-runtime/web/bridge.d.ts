export const KARSTBOX_MESSAGE_TYPE: "host-karstbox";

export type EditorMessage =
  | { readonly action: "status" | "reset" | "restart" | "accepted" | "backup" }
  /** Export in `database` mode; absent, the project's default. */
  | { readonly action: "export"; readonly database?: "sqlite" | "postgres" }
  | { readonly action: "telemetry"; readonly enabled: boolean }
  | { readonly action: "route"; readonly path: string }
  /** Replace the project with another offered starter's (Reset, record, start). */
  | { readonly action: "switch"; readonly starter: string }
  /**
   * Load a listed replay: in place when the service can, else replace the project with its
   * starter and record the replay; `backup` first; `confirmed` when the person confirmed it.
   */
  | {
      readonly action: "replay";
      readonly replay: string;
      readonly backup: boolean;
      readonly confirmed: boolean;
    }
  /** The frame's first delivery outcome, which its editor displays (`karstbox-bridge.ts`). */
  | { readonly action: "delivered"; readonly outcome: "installed" | "refused" | "held" }
  /** The resource monitor's subscription (`resources.js`); `off` ends it. */
  | { readonly action: "resources"; readonly subscribe: "footer" | "tab" | "off" };

export type PageMessage =
  | { readonly action: "persist-status"; readonly persisted: boolean }
  | { readonly action: "telemetry-status"; readonly enabled: boolean }
  | { readonly action: "restarted"; readonly crashed: boolean }
  /** A finished reset; `replay` names the replay a load opened. */
  | { readonly action: "reset-done"; readonly loginLost: boolean; readonly replay?: string }
  | {
      readonly action: "export-status" | "backup-status";
      readonly outcome: "downloaded" | "failed";
      readonly message?: string;
    }
  /** A replay load refused before anything changed: its scenario could not be fetched. */
  | { readonly action: "replay-status"; readonly outcome: "failed"; readonly message: string }
  /** The running service loaded the replay in place, and the record names it. */
  | { readonly action: "replay-status"; readonly outcome: "loaded"; readonly replay: string }
  /** The service found more than replays touched the project: the person confirms first. */
  | { readonly action: "replay-status"; readonly outcome: "refused"; readonly reason: "edited" }
  | { readonly action: "navigate"; readonly path: string }
  | { readonly action: "resources"; readonly sample: import("./resources.js").ResourceSample }
  /** On every binding: the offered starters and the recorded one. */
  | {
      readonly action: "starters";
      readonly starters: readonly {
        readonly name: string;
        readonly title: string;
        readonly description: string;
      }[];
      readonly starter: string;
    }
  /** On every binding: the listed replays (none while a starter is forced) and the one this start serves. */
  | {
      readonly action: "replays";
      readonly replays: readonly Omit<import("./lifecycle.js").ListedReplay, "file">[];
      readonly replay: string | null;
    };

/** A reply is dropped when the requesting document's binding is no longer current. */
export type PageReply = (message: PageMessage) => boolean | void;

export function parseEditorMessage(data: unknown): EditorMessage | null;

/** A `favicon` message's `href` when it is an inline SVG of at most 16 KiB, else null. */
export function faviconHref(value: unknown): string | null;

export interface BridgeWindow {
  addEventListener(
    type: "message",
    listener: (event: { data: unknown; origin: string; source: unknown }) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: { data: unknown; origin: string; source: unknown }) => void,
  ): void;
}

export interface PreviewWindow {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface PageBridge {
  documentLoaded(): void;
  invalidate(): void;
  post(message: PageMessage): boolean;
  dispose(): void;
}

export function createPageBridge(options: {
  readonly window: BridgeWindow;
  readonly previewOrigin: string;
  readonly frame: () => PreviewWindow | null | undefined;
  /** `client`: the Helm client id the asking editor is bound to. */
  readonly onAction: (message: EditorMessage, reply: PageReply, client: string) => void;
  /** Runs whenever the binding resets: a frame load, `invalidate()` or a new challenge. */
  readonly onUnbound?: () => void;
  /** The frame's tab icon, an inline SVG; accepted bound or not. */
  readonly onFavicon?: (href: string) => void;
  readonly mintGeneration?: () => string;
  readonly mintHelloToken?: () => string;
}): PageBridge;

export interface PageRouteSync {
  previewUrl(origin: string): string;
  /** The address becomes `/` without a new entry: a replaced project opens at its root. */
  home(): void;
  onRoute(message: EditorMessage): boolean;
  dispose(): void;
}
export function createPageRouteSync(options: { window: Window; bridge: PageBridge }): PageRouteSync;
