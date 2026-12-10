/**
 * The Project section's transport (`docs/specs/helm.md#browser-routes`): Restart, Reset and
 * Download app (the export), locally through the service's routes and on karstbox through the page bridge.
 * Either way a finished action arrives as a `ProjectReport` (the karstbox bridge's reports), so the
 * section renders one set of outcomes. karstbox also loads a curated replay (`replay`), and
 * `readProjectFresh` tells whether loading one may skip its confirmation (D15, R3).
 */
import {
  PROJECT_EXPORT_DATABASES,
  PROJECT_EXPORT_EXCLUDED_ATTACHMENTS_HEADER,
  PROJECT_EXPORT_PATH,
  parseProjectExportAvailabilityV1,
  parseProjectExportExcludedAttachmentsV1,
  parseProjectExportRefusalV1,
  type ProjectExportDatabaseV1,
} from "../project-export-protocol";
import {
  PROJECT_RESET_PATH,
  PROJECT_RESTART_PATH,
  PROJECT_STATUS_PATH,
  parseProjectLifecycleReplyV1,
  parseProjectStatusV1,
  type ProjectConversationsV1,
  type ProjectLifecycleActionV1,
  type ProjectLifecycleDiagnosticV1,
  type ProjectStatusV1,
} from "../project-protocol";
import { HELM_CLIENT_HEADER, helmPageChannel, readHelmClientId } from "@karst/chat/binding";
import type {
  KarstboxBridge,
  KarstboxStarter,
  KarstboxStarters,
} from "@karst/client-runtime/karstbox-bridge";
import { mergeNotes, settingsNote, type DiagnosticLike, type SettingsNote } from "./settings-note";
import { readStored, writeStored } from "./storage";

/** A finished action. A local export reports how many program attachments it left out (base-only). */
export type ProjectReport =
  | {
      readonly action: "export-status";
      readonly outcome: "downloaded";
      readonly excludedAttachments?: number;
    }
  | { readonly action: "export-status"; readonly outcome: "failed"; readonly message: string }
  /** A local export the service refused. */
  | {
      readonly action: "export-status";
      readonly outcome: "refused";
      readonly diagnostics: readonly DiagnosticLike[];
    }
  | { readonly action: "backup-status"; readonly outcome: "downloaded" }
  | { readonly action: "backup-status"; readonly outcome: "failed"; readonly message: string }
  | { readonly action: "restarted"; readonly crashed: boolean }
  /** A karstbox replay load refused before anything changed. */
  | { readonly action: "replay-status"; readonly outcome: "failed"; readonly message: string }
  /** The running service loaded the replay in place: this Helm stays and opens it. */
  | { readonly action: "replay-status"; readonly outcome: "loaded"; readonly replay: string }
  /** More than replays touched the project and the pick was not confirmed: nothing changed. */
  | { readonly action: "replay-status"; readonly outcome: "refused"; readonly reason: "edited" }
  /** A finished reset; `replay` names the replay a karstbox load opened. */
  | { readonly action: "reset-done"; readonly loginLost: boolean; readonly replay?: string };

/** An action that stops the service: Restart, Reset, and karstbox's Download backup and replay load. */
export type ProjectStopAction = ProjectLifecycleActionV1 | "backup" | "replay";

/** The immediate answer to a Restart, Reset or Download backup request. */
export type ProjectLifecycleResult =
  /** Taken. `action` is what runs: a request that joined an earlier one names that one's action. */
  | { readonly kind: "accepted"; readonly action: ProjectStopAction }
  /** A Pi turn is running (`known`), or Helm could not tell (`unknown`): ask, then resend with `endRuns`. */
  | { readonly kind: "confirm-runs"; readonly runs: "known" | "unknown" }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProjectLifecycleDiagnosticV1[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly message: string };

/** An export mode: the exported app's database. */
export type ProjectExportDatabase = ProjectExportDatabaseV1;

export type ProjectExportModeAvailability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: SettingsNote };

/** Each export mode's availability, and the mode Download app runs. */
export interface ProjectExportAvailability {
  /**
   * The project's default mode, which Download app without a mode runs; `null` when Helm cannot tell
   * (karstbox, whose page has no probe): the exporter then picks it.
   */
  readonly default: ProjectExportDatabase | null;
  readonly modes: Readonly<Record<ProjectExportDatabase, ProjectExportModeAvailability>>;
}

/** Both modes unavailable for one reason (no exporter, no client, a failed probe). */
const UNAVAILABLE = "Not available for this project.";

function exportUnavailable(reason: SettingsNote): ProjectExportAvailability {
  const mode = { available: false, reason } as const;
  return { default: null, modes: { sqlite: mode, postgres: mode } };
}

const EXPORT_DATABASE_LABELS: Readonly<Record<ProjectExportDatabase, string>> = {
  sqlite: "SQLite",
  postgres: "Postgres",
};

/** One mode in the Download app menu. */
export interface ProjectExportMenuItem {
  readonly database: ProjectExportDatabase;
  /** The mode's name, with ` (default)` on the project's default. */
  readonly label: string;
  readonly enabled: boolean;
  /** Why the mode cannot export; `null` while it can or before the probe answered. */
  readonly reason: SettingsNote | null;
}

/** What the Download app split button shows for an availability (`null`: not probed yet). */
export interface ProjectExportMenu {
  /** The main part, Download app in the default mode, can run. */
  readonly main: boolean;
  readonly items: readonly ProjectExportMenuItem[];
  /** Every mode refused: why, for the row's description. */
  readonly blocked: SettingsNote | null;
}

export function projectExportMenu(
  availability: ProjectExportAvailability | null,
): ProjectExportMenu {
  if (availability === null) {
    return {
      main: false,
      items: PROJECT_EXPORT_DATABASES.map((database) => ({
        database,
        label: EXPORT_DATABASE_LABELS[database],
        enabled: false,
        reason: null,
      })),
      blocked: null,
    };
  }
  const items = PROJECT_EXPORT_DATABASES.map((database): ProjectExportMenuItem => {
    const mode = availability.modes[database];
    return {
      database,
      label: `${EXPORT_DATABASE_LABELS[database]}${availability.default === database ? " (default)" : ""}`,
      enabled: mode.available,
      reason: mode.available ? null : mode.reason,
    };
  });
  const reasons = items.flatMap((item) => (item.reason === null ? [] : [item.reason]));
  // Without a known default the exporter picks the mode, so the main part needs both.
  return {
    main:
      availability.default === null
        ? reasons.length === 0
        : availability.modes[availability.default].available,
    items,
    blocked: items.every((item) => !item.enabled) ? mergeNotes(reasons) : null,
  };
}

export interface ProjectChannel {
  readonly host: "local" | "karstbox";
  restart(endRuns: boolean): Promise<ProjectLifecycleResult>;
  reset(endRuns: boolean): Promise<ProjectLifecycleResult>;
  /**
   * karstbox only: Download backup, every stored file of the project read by the page, which stops
   * the service for it and starts it again; its outcome arrives as a `backup-status` report.
   */
  backup?(endRuns: boolean): Promise<ProjectLifecycleResult>;
  /**
   * karstbox only: loads listed replay `replay` (the page's `KarstboxPageState.replays`),
   * downloading a backup first when `backup`; `confirmed` when the person confirmed replacing the
   * project. In place it finishes with `replay-status` `loaded`, or `refused` `edited` when the
   * pick must be confirmed first. By restart it finishes with a `reset-done` report naming the
   * replay, or, when the backup fails, a failed `backup-status` with the project unchanged; both
   * reach the Helm that loads after the restart.
   */
  replay?(
    replay: string,
    backup: boolean,
    confirmed: boolean,
    endRuns: boolean,
  ): Promise<ProjectLifecycleResult>;
  /**
   * Starts an export in mode `database` (absent: the project's default); its outcome arrives as an
   * `export-status` report.
   */
  export(database?: ProjectExportDatabase): Promise<void>;
  exportAvailability(): Promise<ProjectExportAvailability>;
  /**
   * Local only: the title of the starter the project records (`ProjectStatusV1.starter`), null
   * without one or when the status cannot be read. karstbox's page reports its starters instead.
   */
  starter?(): Promise<string | null>;
  /**
   * Hears each finished action, including one reported before this Helm document listened (after a
   * restart or reset), which the first such listener takes. With `held: false` it hears only
   * actions finished while it listens and leaves that one to Settings. Returns the unsubscribe.
   */
  onReport(
    listener: (report: ProjectReport) => void,
    options?: { readonly held?: boolean },
  ): () => void;
}

/** KST_AGENT_RUNS_ACTIVE: a Pi conversation is starting or mid-turn and the request did not say `endRuns`. */
const PROJECT_RUNS_ACTIVE_CODE = "KST_AGENT_RUNS_ACTIVE";
/** KST_RESTART_CONFIGURATION_INVALID: restart refused, `karst.config.json` is invalid. */
const PROJECT_CONFIGURATION_INVALID_CODE = "KST_RESTART_CONFIGURATION_INVALID";

/**
 * A local Restart or Reset reloads the page; the accepted action is kept in this tab's
 * `sessionStorage` (origin-scoped, so per project origin) and reported by the next page's channel.
 */
export const PROJECT_RELOAD_REPORT_KEY = "karst.helm.project-lifecycle.v1";

const REPLY_MAX_CHARS = 1024 * 1024;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The archive name from `content-disposition: attachment; filename="<name>-export.zip"`. */
export function exportFileName(disposition: string | null): string {
  const match = /filename="([A-Za-z0-9][A-Za-z0-9._-]*\.zip)"/u.exec(disposition ?? "");
  return match?.[1] ?? "project-export.zip";
}

/** Offers `blob` as a download named `fileName` through an `<a download>` object URL. */
function offerBlobDownload(blob: Blob, fileName: string, doc: Document = document): void {
  const url = URL.createObjectURL(blob);
  const link = doc.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  link.hidden = true;
  doc.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // The click starts the download from the URL; revoke it once the browser has read it.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

function reporter(): {
  readonly emit: (report: ProjectReport) => void;
  readonly add: (listener: (report: ProjectReport) => void) => () => void;
} {
  const listeners = new Set<(report: ProjectReport) => void>();
  return {
    emit: (report) => {
      for (const listener of [...listeners]) listener(report);
    },
    add: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface LocalProjectChannelOptions {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly clientId: () => string | null;
  readonly download?: (blob: Blob, fileName: string) => void;
  /** This tab's storage for the report that outlives the reload. */
  readonly storage?: {
    read(key: string): string | null;
    write(key: string, value: string | null): void;
  };
}

export function createLocalProjectChannel(options: LocalProjectChannelOptions): ProjectChannel {
  const reports = reporter();
  const storage = options.storage ?? { read: readStored, write: writeStored };
  const download =
    options.download ??
    ((blob, fileName) => {
      offerBlobDownload(blob, fileName);
    });
  let reloadReportRead = false;
  const post = (path: string, clientId: string, body: unknown): Promise<Response> =>
    options.fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", [HELM_CLIENT_HEADER]: clientId },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  const lifecycle = async (
    action: ProjectLifecycleActionV1,
    endRuns: boolean,
  ): Promise<ProjectLifecycleResult> => {
    const clientId = options.clientId();
    if (clientId === null) return { kind: "unavailable" };
    try {
      const response = await post(
        action === "restart" ? PROJECT_RESTART_PATH : PROJECT_RESET_PATH,
        clientId,
        { endRuns },
      );
      if (response.status === 404) return { kind: "unavailable" };
      const text = await response.text();
      if (text.length > REPLY_MAX_CHARS) throw new TypeError("the reply is too large");
      const reply = parseProjectLifecycleReplyV1(JSON.parse(text));
      if (reply.outcome === "accepted") {
        if (response.status !== 202)
          throw new Error(`accepted with HTTP ${String(response.status)}`);
        storage.write(PROJECT_RELOAD_REPORT_KEY, reply.action);
        return { kind: "accepted", action: reply.action };
      }
      if (response.status < 400) throw new Error(`refused with HTTP ${String(response.status)}`);
      if (!endRuns && reply.diagnostics.some((item) => item.code === PROJECT_RUNS_ACTIVE_CODE))
        return { kind: "confirm-runs", runs: "known" };
      return { kind: "refused", diagnostics: reply.diagnostics };
    } catch (error) {
      return {
        kind: "unknown",
        message: `${action === "restart" ? "Restart" : "Reset"} outcome unknown: ${message(error)}`,
      };
    }
  };
  const exportReport = async (database?: ProjectExportDatabase): Promise<ProjectReport> => {
    const failed = (text: string): ProjectReport => ({
      action: "export-status",
      outcome: "failed",
      message: text,
    });
    const clientId = options.clientId();
    if (clientId === null) return failed(UNAVAILABLE);
    try {
      const response = await post(PROJECT_EXPORT_PATH, clientId, {
        kind: "export",
        ...(database === undefined ? {} : { database }),
      });
      if (response.status === 404) return failed(UNAVAILABLE);
      if (response.status !== 200) {
        const text = await response.text();
        if (text.length > REPLY_MAX_CHARS) throw new TypeError("the refusal is too large");
        return {
          action: "export-status",
          outcome: "refused",
          diagnostics: parseProjectExportRefusalV1(JSON.parse(text)).diagnostics,
        };
      }
      if (response.headers.get("content-type")?.split(";", 1)[0] !== "application/zip")
        throw new TypeError("the reply is not a zip");
      // Read before the download, so a malformed header never reports a complete export.
      const excluded = parseProjectExportExcludedAttachmentsV1(
        response.headers.get(PROJECT_EXPORT_EXCLUDED_ATTACHMENTS_HEADER),
      );
      const blob = await response.blob();
      download(blob, exportFileName(response.headers.get("content-disposition")));
      return {
        action: "export-status",
        outcome: "downloaded",
        ...(excluded.length === 0 ? {} : { excludedAttachments: excluded.length }),
      };
    } catch (error) {
      return failed(`Outcome unknown: ${message(error)}`);
    }
  };
  return {
    host: "local",
    restart: (endRuns) => lifecycle("restart", endRuns),
    reset: (endRuns) => lifecycle("reset", endRuns),
    async export(database) {
      reports.emit(await exportReport(database));
    },
    async exportAvailability() {
      const clientId = options.clientId();
      if (clientId === null) return exportUnavailable(settingsNote(UNAVAILABLE));
      try {
        const response = await post(PROJECT_EXPORT_PATH, clientId, { kind: "probe" });
        if (response.status === 404) return exportUnavailable(settingsNote(UNAVAILABLE));
        const text = await response.text();
        if (text.length > REPLY_MAX_CHARS) throw new TypeError("the reply is too large");
        if (response.status !== 200)
          return exportUnavailable(
            settingsNote("", parseProjectExportRefusalV1(JSON.parse(text)).diagnostics),
          );
        const availability = parseProjectExportAvailabilityV1(JSON.parse(text));
        const mode = (database: ProjectExportDatabase): ProjectExportModeAvailability => {
          const value = availability.modes[database];
          return value.available
            ? { available: true }
            : { available: false, reason: settingsNote("", [value.diagnostic]) };
        };
        return {
          default: availability.default,
          modes: { sqlite: mode("sqlite"), postgres: mode("postgres") },
        };
      } catch (error) {
        return exportUnavailable(settingsNote(`Availability unknown: ${message(error)}`));
      }
    },
    async starter() {
      const clientId = options.clientId();
      if (clientId === null) return null;
      try {
        const response = await options.fetch(PROJECT_STATUS_PATH, {
          headers: { [HELM_CLIENT_HEADER]: clientId },
          cache: "no-store",
        });
        if (response.status !== 200) return null;
        const text = await response.text();
        if (text.length > REPLY_MAX_CHARS) return null;
        return parseProjectStatusV1(JSON.parse(text)).starter;
      } catch {
        return null;
      }
    },
    onReport(listener, options) {
      const remove = reports.add(listener);
      if (options?.held !== false && !reloadReportRead) {
        reloadReportRead = true;
        const action = storage.read(PROJECT_RELOAD_REPORT_KEY);
        if (action !== null) {
          storage.write(PROJECT_RELOAD_REPORT_KEY, null);
          const report: ProjectReport | null =
            action === "restart"
              ? { action: "restarted", crashed: false }
              : action === "reset"
                ? { action: "reset-done", loginLost: false }
                : null;
          if (report !== null)
            queueMicrotask(() => {
              reports.emit(report);
            });
        }
      }
      return remove;
    },
  };
}

export interface KarstboxProjectChannelOptions {
  readonly bridge: Pick<KarstboxBridge, "post" | "exportProject" | "onReport" | "replay">;
  /**
   * Whether a Pi conversation is starting or mid-turn, as Helm's conversation catalogue shows
   * `busy`; `null` when the catalogue could not be read. karstbox has no service refusal.
   */
  readonly turnsActive?: () => Promise<boolean | null>;
}

/** Reads Helm's conversation catalogue once; the service's KST_AGENT_RUNS_ACTIVE check uses the same predicate. */
async function catalogueTurnsActive(): Promise<boolean | null> {
  const listed = await helmPageChannel().list();
  return listed.ok ? listed.list.sessions.some((row) => row.busy === true) : null;
}

export function createKarstboxProjectChannel(
  options: KarstboxProjectChannelOptions,
): ProjectChannel {
  const turnsActive = options.turnsActive ?? catalogueTurnsActive;
  const lifecycle = async (
    action: ProjectStopAction,
    endRuns: boolean,
    send: () => void = () => {
      options.bridge.post(action as Exclude<ProjectStopAction, "replay">);
    },
  ): Promise<ProjectLifecycleResult> => {
    if (!endRuns) {
      const active = await turnsActive().catch(() => null);
      if (active !== false)
        return { kind: "confirm-runs", runs: active === true ? "known" : "unknown" };
    }
    send();
    return { kind: "accepted", action };
  };
  return {
    host: "karstbox",
    restart: (endRuns) => lifecycle("restart", endRuns),
    reset: (endRuns) => lifecycle("reset", endRuns),
    backup: (endRuns) => lifecycle("backup", endRuns),
    replay: (replay, backup, confirmed, endRuns) =>
      lifecycle("replay", endRuns, () => {
        options.bridge.replay(replay, backup, confirmed);
      }),
    // The page takes this only from the frame it shows while the service runs.
    export: async (database) => {
      options.bridge.exportProject(database);
    },
    // The page has no probe: both modes stay offered, a refusal arrives as the export's report.
    exportAvailability: async () => ({
      default: null,
      modes: { sqlite: { available: true }, postgres: { available: true } },
    }),
    onReport: (listener, held) => options.bridge.onReport(listener, held),
  };
}

/** The current shell's local channel. */
export function projectPageChannel(): ProjectChannel {
  return createLocalProjectChannel({
    fetch: (url, init) => globalThis.fetch(url, init),
    clientId: () => (typeof document === "undefined" ? null : readHelmClientId(document)),
  });
}

/** Each stopping action's words: its name, its "-ing" form and its running-turn confirmation. */
const STOP_ACTIONS: Readonly<
  Record<
    ProjectStopAction,
    { readonly name: string; readonly ending: string; readonly endTurn: string }
  >
> = {
  restart: { name: "Restart", ending: "restarting", endTurn: "End the turn and restart" },
  reset: { name: "Reset", ending: "resetting", endTurn: "End the turn and reset" },
  backup: {
    name: "Download full backup",
    ending: "backing up",
    endTurn: "End the turn and back up",
  },
  replay: { name: "Replay", ending: "loading the replay", endTurn: "End the turn and load" },
};

/**
 * The section's status line for a Restart, Reset or Download backup answer; a `confirm-runs`
 * answer is a confirmation instead.
 */
export function projectLifecycleNotice(
  action: ProjectStopAction,
  result: Exclude<ProjectLifecycleResult, { kind: "confirm-runs" }>,
): { readonly note: SettingsNote; readonly error: boolean } {
  switch (result.kind) {
    case "accepted":
      return {
        note: settingsNote(
          result.action === "backup"
            ? "Backing up; the project restarts after."
            : result.action === "replay"
              ? "Loading the replay…"
              : result.action === "restart"
                ? "Restarting…"
                : "Resetting…",
        ),
        error: false,
      };
    case "refused": {
      const invalid = result.diagnostics.some(
        (item) => item.code === PROJECT_CONFIGURATION_INVALID_CODE,
      );
      return {
        note: settingsNote(
          invalid ? "Fix karst.config.json in Configuration, Edit file." : "",
          result.diagnostics,
        ),
        error: true,
      };
    }
    case "unavailable":
      return {
        note: settingsNote(`${STOP_ACTIONS[action].name} is not available for this project.`),
        error: true,
      };
    case "unknown":
      return { note: settingsNote(result.message), error: true };
  }
}

/** The Project section's open confirmation: Reset, or a stopping action a running Pi turn holds. */
export type ProjectConfirm =
  | { readonly kind: "reset" }
  | {
      readonly kind: "runs";
      readonly action: ProjectStopAction;
      readonly runs: "known" | "unknown";
    };

/** What a confirmation dialog says. */
export interface ProjectConfirmText {
  readonly title: string;
  readonly description: string;
  readonly action: string;
  readonly destructive: boolean;
  /** The action button's `data-page-action`. */
  readonly mark: string;
}

/** Download app carries source only (`docs/specs/project.md`), so the local Reset says so. */
const LOCAL_RESET_TEXT = "Deletes everything, then starts fresh.";

/**
 * The dialog for `confirm`. `starter` is karstbox's recorded starter title, which its Reset
 * restores.
 */
export function projectConfirmText(
  confirm: ProjectConfirm,
  host: ProjectChannel["host"],
  starter?: string,
): ProjectConfirmText {
  if (confirm.kind === "reset")
    return {
      title: "Reset the project?",
      description: host === "local" ? LOCAL_RESET_TEXT : startFreshText(starter),
      action: "Reset",
      destructive: true,
      mark: "confirm-reset",
    };
  const stop = STOP_ACTIONS[confirm.action];
  const known = confirm.runs === "known";
  return {
    title: known ? "End the running turn?" : "End any running turn?",
    description: known
      ? `A Pi turn is running; ${stop.ending} ends it.`
      : `Studio could not tell whether a Pi turn is running; ${stop.ending} ends any running turn.`,
    action: stop.endTurn,
    destructive: confirm.action === "reset",
    mark: "confirm-runs",
  };
}

/**
 * The toast for a finished action; `diagnostics` follow `description`. None for a replay pick the
 * page refused as `edited`: the replays screen asks instead.
 */
export function projectReportToast(report: ProjectReport): {
  readonly title: string;
  readonly description?: string;
  readonly diagnostics?: readonly DiagnosticLike[];
  readonly variant?: "success" | "warning" | "error";
} | null {
  if (report.action === "restarted")
    return { title: report.crashed ? "Restarted after a crash." : "Restarted." };
  if (report.action === "reset-done") {
    const title = report.replay === undefined ? "The project was reset." : "Replay loaded.";
    return report.loginLost
      ? { title, description: "The login was lost; sign in again.", variant: "warning" }
      : { title };
  }
  if (report.action === "replay-status") {
    if (report.outcome === "loaded") return { title: "Replay loaded." };
    if (report.outcome === "refused") return null;
    return { title: "Replay did not load", description: report.message, variant: "error" };
  }
  if (report.action === "backup-status")
    return report.outcome === "downloaded"
      ? { title: "Backup downloaded", variant: "success" }
      : { title: "Download full backup failed", description: report.message, variant: "error" };
  if (report.outcome === "downloaded") {
    const excluded = report.excludedAttachments ?? 0;
    return {
      title: "App downloaded",
      variant: "success",
      ...(excluded === 0
        ? {}
        : {
            description: `${excluded === 1 ? "1 program attachment" : `${String(excluded)} program attachments`} left out.`,
          }),
    };
  }
  if (report.outcome === "refused")
    return { title: "Download app failed", diagnostics: report.diagnostics, variant: "error" };
  return { title: "Download app failed", description: report.message, variant: "error" };
}

/** The Starter row: the recorded starter and the others, in the page's order. */
export function starterRow(starters: KarstboxStarters): {
  readonly current: KarstboxStarter;
  readonly others: readonly KarstboxStarter[];
} {
  return {
    // The bridge admits only a recorded starter among the offered ones.
    current: starters.offered.find((row) => row.name === starters.starter)!,
    others: starters.offered.filter((row) => row.name !== starters.starter),
  };
}

/**
 * karstbox's Start fresh confirmation (Reset, or a switch to `starter`): the project is deleted for
 * good; Download backup keeps a copy.
 */
export function startFreshText(starter: string | undefined): string {
  return (
    `Deletes this project for good and starts a fresh ${starter === undefined ? "" : `${starter} `}starter. ` +
    "Download a backup first to keep a copy."
  );
}

/** What decides whether a karstbox replay load asks first (D15, R3). */
export interface ProjectFreshness {
  /** What the stored conversations hold (`ProjectStatusV1.conversations`). */
  readonly conversations: ProjectConversationsV1;
  /** Keys in the project's `.env`. */
  readonly envKeys: number;
}

/**
 * Whether replacing the project loses nothing the person made, so a replay load skips its
 * confirmation: no conversation, or only replays' (R3), and no `.env` key. Replays are
 * disposable: their revisions and app rows go without asking. Anything else asks.
 */
export function isFreshProject(project: ProjectFreshness): boolean {
  return (
    project.envKeys === 0 &&
    (project.conversations === "none" || project.conversations === "replay")
  );
}

/** Where `readProjectFresh` reads the conditions; it answers null when it cannot tell. */
export interface ProjectFreshnessSources {
  /** The project status route (`PROJECT_STATUS_PATH`). */
  status(): Promise<Omit<ProjectStatusV1, "revision"> | null>;
}

/** The current page's source: the project status route. */
export function pageFreshnessSources(): ProjectFreshnessSources {
  return {
    async status() {
      const clientId = typeof document === "undefined" ? null : readHelmClientId(document);
      if (clientId === null) return null;
      const response = await globalThis.fetch(PROJECT_STATUS_PATH, {
        headers: { [HELM_CLIENT_HEADER]: clientId },
        cache: "no-store",
      });
      if (response.status !== 200) return null;
      const text = await response.text();
      if (text.length > REPLY_MAX_CHARS) return null;
      return parseProjectStatusV1(JSON.parse(text));
    },
  };
}

/**
 * Whether a replay load may skip its confirmation (D15, R3): reads the status and answers
 * `isFreshProject`. A status that cannot be read answers false, so Helm asks.
 */
export async function readProjectFresh(
  sources: ProjectFreshnessSources = pageFreshnessSources(),
): Promise<boolean> {
  const status = await sources.status().catch(() => null);
  return (
    status !== null &&
    isFreshProject({ conversations: status.conversations, envKeys: status.envKeys })
  );
}
