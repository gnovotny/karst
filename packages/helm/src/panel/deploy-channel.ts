/**
 * Deploy's transport and what the Project section shows for it (`docs/specs/helm.md#browser-routes`):
 * `POST /__karst/project/deploy` on the service, in every host. The service runs the deploy and
 * keeps each temporary account's token; Helm sees only the status and the list of past deploys.
 */
import { HELM_CLIENT_HEADER, readHelmClientId } from "@karst/chat/binding";
import {
  PROJECT_DEPLOY_PATH,
  parseProjectDeployStatusV1,
  type ProjectDeployRecordV1,
  type ProjectDeployStageV1,
  type ProjectDeployStatusV1,
} from "../project-deploy-protocol";
import {
  parseProjectExportRefusalV1,
  type ProjectExportWireDiagnosticV1,
} from "../project-export-protocol";
import { settingsNote, type DiagnosticLike, type SettingsNote } from "./settings-note";
import { shortId } from "./history-channel";

/** One answer of the route. */
export type DeployReply =
  | { readonly kind: "status"; readonly status: ProjectDeployStatusV1 }
  /** 404: this service has no Deploy (no exporter). */
  | { readonly kind: "unavailable" }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProjectExportWireDiagnosticV1[] }
  | { readonly kind: "unknown"; readonly message: string };

/** A reply that reads Deploy's state: everything but a refused command. */
export type DeployStatusReply = Exclude<DeployReply, { kind: "refused" }>;

export interface DeployChannel {
  status(deployId?: string): Promise<DeployReply>;
  /** Starts a deploy; the person accepted Cloudflare's terms. */
  deploy(): Promise<DeployReply>;
  /** Replaces a live app in place; `resetData` lets it empty a database whose schema changed. */
  update(deployId: string, resetData: boolean): Promise<DeployReply>;
  remove(deployId: string): Promise<DeployReply>;
  /** Drops a row from the list; Cloudflare is not called. */
  forget(deployId: string): Promise<DeployReply>;
}

const REPLY_MAX_CHARS = 64 * 1024;

export function createDeployChannel(options: {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
}): DeployChannel {
  const send = async (command: unknown): Promise<DeployReply> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    try {
      const response = await options.fetch(PROJECT_DEPLOY_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
        body: JSON.stringify(command),
        cache: "no-store",
      });
      if (response.status === 404) return { kind: "unavailable" };
      const text = await response.text();
      if (text.length > REPLY_MAX_CHARS) throw new TypeError("the reply is too large");
      if (response.status === 200 || response.status === 202)
        return { kind: "status", status: parseProjectDeployStatusV1(JSON.parse(text)) };
      return {
        kind: "refused",
        diagnostics: parseProjectExportRefusalV1(JSON.parse(text)).diagnostics,
      };
    } catch (error) {
      return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
    }
  };
  return {
    status: (deployId) =>
      send(deployId === undefined ? { kind: "status" } : { kind: "status", deployId }),
    deploy: () => send({ kind: "deploy", acceptTerms: true }),
    update: (deployId, resetData) =>
      send({ kind: "update", deployId, ...(resetData ? { resetData } : {}) }),
    remove: (deployId) => send({ kind: "delete", deployId }),
    forget: (deployId) => send({ kind: "forget", deployId }),
  };
}

/** The current shell's channel. */
export function deployPageChannel(): DeployChannel {
  return createDeployChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}

export const DEPLOY_STAGE_TEXT: Readonly<Record<ProjectDeployStageV1, string>> = {
  exporting: "Exporting the project with SQLite…",
  building: "Building the Worker…",
  "creating-account": "Creating a temporary Cloudflare account…",
  uploading: "Uploading the Worker and its assets…",
};

/** One past deploy's row. */
export interface DeployRowView {
  readonly deployId: string;
  /** "Deployed <local date and time>", or "Updated" with the latest update's. */
  readonly deployed: string;
  /** "Revision <short accepted revision id>". */
  readonly revision: string;
  readonly url: string;
  /** The app link's host, which names the row's buttons. */
  readonly host: string;
  /** The claim link, until the expiry by Helm's clock. */
  readonly claimUrl: string | null;
  /** "Claim by <local time>" with the claim link; "Expired or claimed" without it. */
  readonly standing: string;
  /** An update of it runs: no Delete. */
  readonly updating: boolean;
  /** Live: Update and Delete. Ended (expired, claimed or token refused): Remove from list. */
  readonly canDelete: boolean;
  /** Deployed within `DEPLOY_SETTLE_MS`: the app link may not answer yet. */
  readonly settling: boolean;
}

/** How long `workers.dev` may answer 404 (1042) after a deploy: up to about a minute. */
const DEPLOY_SETTLE_MS = 60_000;

/** Karst cannot tell an expired account from a claimed one: both refuse the token. */
export const DEPLOY_ENDED_TEXT = "Expired or claimed";

/** What the Deploy row shows. */
export interface DeployView {
  /** The row shows: a status answered. Before the first status and at a 404 it does not. */
  readonly shown: boolean;
  readonly enabled: boolean;
  /** Why Deploy cannot run; `null` while it can, runs, or before the first status. */
  readonly reason: SettingsNote | null;
  readonly running: boolean;
  readonly progress: string | null;
  readonly failure: SettingsNote | null;
  readonly deleted: boolean;
  /** The past deploys, newest first. */
  readonly rows: readonly DeployRowView[];
  /** Why the list's latest change is not saved yet; `null` once it is. */
  readonly unsaved: SettingsNote | null;
}

const localTime = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const localDateTime = (ms: number): string =>
  new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * The Deploy row and the list for the latest status reply at `now`: an expiry Helm's clock has
 * passed reads ended before the service says so. A refused command is a notice beside it, not a
 * status.
 */
export function deployView(
  reply: DeployStatusReply | null,
  now: number,
  formatTime: (ms: number) => string = localTime,
  formatDateTime: (ms: number) => string = localDateTime,
): DeployView {
  const none = {
    // The row shows once the route answers; a service without an exporter (404) has none.
    shown: reply !== null && reply.kind !== "unavailable",
    enabled: false,
    reason: null,
    running: false,
    progress: null,
    failure: null,
    deleted: false,
    rows: [],
    unsaved: null,
  };
  if (reply === null || reply.kind === "unavailable") return none;
  if (reply.kind === "unknown")
    return { ...none, reason: settingsNote(`Status unknown: ${reply.message}`) };
  const { availability, deploy, deploys, unsaved } = reply.status;
  const reason = availability.available ? null : settingsNote("", [availability.diagnostic]);
  const running = deploy.kind === "running";
  const rows = deploys.map((row): DeployRowView => {
    const claimUrl = row.standing === "available" && now < row.expiresAt ? row.claimUrl : null;
    return {
      deployId: row.deployId,
      deployed:
        row.updatedAt === null
          ? `Deployed ${formatDateTime(row.deployedAt)}`
          : `Updated ${formatDateTime(row.updatedAt)}`,
      revision: `Revision ${shortId(row.acceptedRevisionId)}`,
      url: row.url,
      host: new URL(row.url).host,
      claimUrl,
      standing: claimUrl === null ? DEPLOY_ENDED_TEXT : `Claim by ${formatTime(row.expiresAt)}`,
      updating: running && deploy.updates === row.deployId,
      canDelete: claimUrl !== null,
      settling: claimUrl !== null && now < row.deployedAt + DEPLOY_SETTLE_MS,
    };
  });
  const base = {
    ...none,
    enabled: reason === null && !running,
    reason,
    running,
    rows,
    unsaved: unsaved === undefined ? null : settingsNote("List not saved yet.", [unsaved]),
  };
  switch (deploy.kind) {
    case "idle":
    case "deployed":
    case "updated":
      return base;
    case "running":
      return { ...base, progress: DEPLOY_STAGE_TEXT[deploy.stage] };
    case "failed":
      return { ...base, failure: settingsNote("", deploy.diagnostics) };
    case "deleted":
      return { ...base, deleted: true };
  }
}

/** The open confirmation: Deploy's terms, a listed app's Delete, or an Update that empties its data. */
type DeployConfirm =
  | { readonly kind: "deploy" }
  | { readonly kind: "reset"; readonly deployId: string }
  | { readonly kind: "delete"; readonly deployId: string };

/** The Deploy row's state over its channel. */
export interface DeployState {
  /** The latest status reply; `null` before the first. */
  readonly reply: DeployStatusReply | null;
  readonly confirm: DeployConfirm | null;
  /** A Deploy, Update, Delete or Remove from list is waiting for its answer. */
  readonly sending: boolean;
  /** The deploy whose Update waits for its answer. */
  readonly updating: string | null;
  /** The deploy whose Delete or Remove from list is waiting. */
  readonly changing: string | null;
  /** Why the last Deploy or Delete was refused, or its outcome is unknown. */
  readonly notice: SettingsNote | null;
}

export const DEPLOY_STATE_INITIAL: DeployState = Object.freeze({
  reply: null,
  confirm: null,
  sending: false,
  updating: null,
  changing: null,
  notice: null,
});

export interface DeployController {
  state(): DeployState;
  refresh(): void;
  /** Opens the terms confirmation. */
  ask(): void;
  /** Updates a listed app; a changed database schema opens its confirmation. */
  update(deployId: string): void;
  /** Opens a listed app's Delete confirmation. */
  askRemove(deployId: string): void;
  cancel(): void;
  /** Runs the open confirmation: Deploy (the person accepted Cloudflare's terms), Update or Delete. */
  confirm(): void;
  /** Drops a row from the list. */
  forget(deployId: string): void;
  dispose(): void;
}

/** A running deploy is read again after this long. */
export const DEPLOY_POLL_MS = 1000;
/**
 * Unanswered reads of a running deploy before Helm says its outcome is unknown; a browser-runtime
 * restart takes a while, and the restarted service answers KST_CLOUDFLARE_DEPLOY_INTERRUPTED.
 */
export const DEPLOY_POLL_FAILURES = 60;

/** A toast the controller raises; `diagnostics` follow `description`. */
export interface DeployToast {
  readonly title: string;
  readonly description?: string;
  readonly diagnostics?: readonly DiagnosticLike[];
  readonly variant: "success" | "error";
}

/**
 * Follows a running deploy until it settles, announcing a settled one it followed: Deployed, or
 * Deploy failed with its diagnostics. `schedule` returns its cancel.
 */
export function createDeployController(
  channel: DeployChannel,
  hooks: {
    readonly changed: (state: DeployState) => void;
    readonly toast: (toast: DeployToast) => void;
    readonly schedule?: (run: () => void, ms: number) => () => void;
  },
): DeployController {
  const schedule =
    hooks.schedule ??
    ((run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  let state: DeployState = DEPLOY_STATE_INITIAL;
  let disposed = false;
  let cancelPoll: (() => void) | null = null;
  let failures = 0;
  /**
   * Status reads `refresh` sent, and commands: a refresh's answer lands only when nothing was sent
   * after it, whatever order they answer in.
   */
  let reads = 0;
  /** The update this controller asked for, by its own id: only its failure asks for a reset. */
  let asked: string | null = null;
  /** A notice about a run still followed, which the run's outcome replaces; a refusal stays. */
  let passing: SettingsNote | null = null;
  const pass = (text: string): void => {
    passing = settingsNote(text);
    set({ notice: passing });
  };
  const set = (next: Partial<DeployState>) => {
    if (disposed) return;
    state = { ...state, ...next };
    hooks.changed(state);
  };
  const running = (): string | null => {
    const deploy = state.reply?.kind === "status" ? state.reply.status.deploy : null;
    return deploy?.kind === "running" ? deploy.deployId : null;
  };
  /** Takes a status reply; a followed deploy that settled is announced. */
  const take = (reply: DeployReply, followed: string | null): void => {
    if (disposed) return;
    if ((reply.kind === "unknown" || reply.kind === "refused") && followed !== null) {
      // A running deploy keeps its row while its status cannot be read.
      failures += 1;
      if (failures < DEPLOY_POLL_FAILURES) return poll(followed);
      set({
        notice:
          reply.kind === "unknown"
            ? settingsNote(`Outcome unknown: ${reply.message}`)
            : settingsNote("Outcome unknown.", reply.diagnostics),
      });
      return;
    }
    if (reply.kind === "refused") {
      set({ notice: settingsNote("", reply.diagnostics) });
      return;
    }
    failures = 0;
    const deploy = reply.kind === "status" ? reply.status.deploy : null;
    const said = followed !== null && deploy?.kind !== "running" && state.notice === passing;
    set(said ? { reply, notice: null } : { reply });
    if (deploy?.kind === "running") return poll(deploy.deployId);
    if (followed !== null && deploy?.kind === "failed" && deploy.deployId === followed) {
      if (
        deploy.updates !== undefined &&
        deploy.diagnostics[0].code === "KST_CLOUDFLARE_UPDATE_RESETS_DATA" &&
        asked === followed &&
        state.confirm === null
      ) {
        set({ confirm: { kind: "reset", deployId: deploy.updates } });
        return;
      }
      hooks.toast({
        title: deploy.updates === undefined ? "Deploy failed" : "Update failed",
        diagnostics: deploy.diagnostics,
        variant: "error",
      });
    }
    if (followed !== null && deploy?.kind === "updated" && deploy.deployId === followed)
      hooks.toast({
        title: "Updated",
        description: "The old version may answer for a few seconds.",
        variant: "success",
      });
    if (followed !== null && deploy?.kind === "deployed" && deploy.deployId === followed) {
      const rows = reply.kind === "status" ? reply.status.deploys : [];
      const url = rows.find((row) => row.deployId === followed)?.url;
      hooks.toast({
        title: "Deployed",
        // workers.dev answers 404 (1042) for up to about a minute after the deploy.
        description: `${url ?? "The link"} may answer 404 for a minute.`,
        variant: "success",
      });
    }
  };
  const poll = (deployId: string): void => {
    cancelPoll?.();
    cancelPoll = schedule(() => {
      cancelPoll = null;
      void channel.status(deployId).then((reply) => take(reply, deployId));
    }, DEPLOY_POLL_MS);
  };
  const send = (
    request: () => Promise<DeployReply>,
    row: Partial<Pick<DeployState, "changing" | "updating">> = {},
  ): void => {
    if (state.sending) return;
    // The command's reply carries the status: a refresh still in flight is older.
    reads += 1;
    set({ sending: true, ...row, confirm: null, notice: null });
    const updating = row.updating ?? null;
    /** Takes a reply to the command, or the status read after one that was lost. */
    const answered = (reply: DeployReply, lost: boolean): void => {
      const deploy = reply.kind === "status" ? reply.status.deploy : null;
      if (updating !== null && deploy?.kind === "running") {
        if (deploy.updates === updating) asked = deploy.deployId;
        else if (!lost) pass("Another deploy is running. This update did not start.");
      }
      take(reply, null);
    };
    void request().then(async (reply) => {
      set({ sending: false, changing: null, updating: null });
      if (reply.kind !== "unknown") return answered(reply, false);
      pass(`Outcome unknown: ${reply.message}`);
      // The command may have started a run: follow it.
      const read = await channel.status();
      if (read.kind === "status" && !state.sending) answered(read, true);
    });
  };
  return {
    state: () => state,
    refresh: () => {
      if (running() !== null || state.sending) return;
      const read = (reads += 1);
      void channel.status().then((reply) => {
        if (read === reads) take(reply, null);
      });
    },
    ask: () => set({ confirm: { kind: "deploy" }, notice: null }),
    update: (deployId) => send(() => channel.update(deployId, false), { updating: deployId }),
    askRemove: (deployId) => set({ confirm: { kind: "delete", deployId }, notice: null }),
    cancel: () => set({ confirm: null }),
    confirm: () => {
      const confirm = state.confirm;
      if (confirm?.kind === "deploy") send(() => channel.deploy());
      else if (confirm?.kind === "reset")
        send(() => channel.update(confirm.deployId, true), { updating: confirm.deployId });
      else if (confirm?.kind === "delete")
        send(() => channel.remove(confirm.deployId), { changing: confirm.deployId });
    },
    forget: (deployId) => send(() => channel.forget(deployId), { changing: deployId }),
    dispose: () => {
      disposed = true;
      cancelPoll?.();
    },
  };
}

/** An action a turn's card offers for the revision it saved. */
export type TurnDeployAction =
  | { readonly kind: "open"; readonly url: string; readonly host: string }
  | { readonly kind: "deploy" }
  | {
      readonly kind: "update";
      readonly deployId: string;
      readonly host: string;
      /** "Expires <local time>": Update keeps the app's expiry. */
      readonly expires: string;
    };

/** A turn card's Deploy: the main action, the menu's, and a run under way. */
export interface TurnDeployChoice {
  readonly primary: TurnDeployAction;
  readonly menu: readonly TurnDeployAction[];
  /** A deploy or update runs: the main action waits and `progress` names its stage. */
  readonly running: boolean;
  readonly progress: string | null;
}

/** Under this long before its expiry a live app is not worth updating: New deploy leads. */
export const TURN_DEPLOY_UPDATE_MIN_LEFT_MS = 5 * 60_000;

/**
 * What the card of the turn that saved `revision` offers, at `now`; null for nothing. The caller
 * shows it only while `revision` is the latest accepted one, since Deploy builds that. A live app
 * (by Helm's clock) already built from `revision` leads as Open, with New deploy in the menu; else
 * the newest live app leads as Update, with New deploy and the other live apps' Updates in the
 * menu, unless it expires within `TURN_DEPLOY_UPDATE_MIN_LEFT_MS`, when New deploy leads and the
 * Updates are in the menu; with none live, Deploy alone. While Deploy is unavailable only Open
 * shows.
 */
export function turnDeployChoice(
  reply: DeployStatusReply | null,
  revision: string,
  now: number,
  formatTime: (ms: number) => string = localTime,
): TurnDeployChoice | null {
  if (reply?.kind !== "status") return null;
  const { availability, deploy, deploys } = reply.status;
  const live = deploys.filter((row) => row.standing === "available" && now < row.expiresAt);
  const running = deploy.kind === "running";
  const progress = deploy.kind === "running" ? DEPLOY_STAGE_TEXT[deploy.stage] : null;
  const built = live.find((row) => row.acceptedRevisionId === revision);
  const open = (row: ProjectDeployRecordV1): TurnDeployAction => ({
    kind: "open",
    url: row.url,
    host: new URL(row.url).host,
  });
  if (!availability.available)
    return built === undefined ? null : { primary: open(built), menu: [], running, progress };
  const fresh: TurnDeployAction = { kind: "deploy" };
  if (built !== undefined) return { primary: open(built), menu: [fresh], running, progress };
  const updates = live.map((row): TurnDeployAction => ({
    kind: "update",
    deployId: row.deployId,
    host: new URL(row.url).host,
    expires: `Expires ${formatTime(row.expiresAt)}`,
  }));
  const [newest] = live;
  if (newest === undefined) return { primary: fresh, menu: [], running, progress };
  if (newest.expiresAt - now < TURN_DEPLOY_UPDATE_MIN_LEFT_MS)
    return { primary: fresh, menu: updates, running, progress };
  return { primary: updates[0]!, menu: [fresh, ...updates.slice(1)], running, progress };
}
