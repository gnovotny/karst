/**
 * Helm's Deploy: `POST /__karst/project/deploy` (`@karst/helm/project-deploy-protocol`). One deploy
 * or update runs at a time: the SQLite export, the Worker build, then the deploy client, onto a
 * fresh temporary account (Deploy) or over a listed live deploy's app (Update). Each finished deploy joins the list in the project's host state
 * (`deploy-records.ts`) with its account's token, for Delete after a reload or restart, until it
 * expires. A running deploy lives only in this route's memory: one the service process does not
 * know answers KST_CLOUDFLARE_DEPLOY_INTERRUPTED.
 */
import {
  PROJECT_DEPLOY_COMMAND_MAX_BYTES,
  PROJECT_DEPLOY_LIST_MAX,
  parseProjectDeployCommandV1,
  type ProjectDeployAvailabilityV1,
  type ProjectDeployCommandV1,
  type ProjectDeployRecordV1,
  type ProjectDeployStageV1,
  type ProjectDeployStateV1,
  type ProjectDeployStatusV1,
} from "@karst/helm/project-deploy-protocol";
import type {
  ProjectExportRefusalV1,
  ProjectExportWireDiagnosticV1,
} from "@karst/helm/project-export-protocol";
import type { AcceptedTransactionSiteV1 } from "@karst/authoring/accepted-deploy-facts";

import type { ProjectExportRequestV1 } from "../control-protocol.js";
import type { ProjectPromotionRecord } from "../project-promotion.js";
import type { AcceptedHistoryEjectReader } from "../source-export.js";
import { projectHostFailed } from "../diagnostics.js";
import { HistoryRequestError } from "../project-history-diagnostics.js";
import { exportedTree, type ProjectExportRouteV1 } from "../project-export-route.js";
import { CloudflareDeployError } from "./deploy-error.js";
import {
  fileDeployRecordStore,
  projectDeployRecordsPath,
  type DeployRecordStoreV1,
  type StoredDeployV1,
} from "./deploy-records.js";
import {
  deployNetworkUnavailable,
  deployToTemporaryAccount,
  migrationTagOf,
  removeDeployment,
  updateDeployment,
  updateUnavailable,
  type CloudflareDeployFetch,
  type CloudflareDeployStage,
  type CloudflareDeploymentV1,
  type CloudflareRemovalV1,
  type CloudflareUpdateV1,
} from "./deploy.js";
import { exportedMigrations, type ExportedMigration } from "./deploy-schema.js";
import { solveChallengeOffThread, type PowChallenge, type PowSolution } from "./pow.js";
import {
  deployBuildFactsV1,
  deployTransactionSitesV1,
  type DeployBuildFactsV1,
} from "./build/facts.js";
import type { CloudflareWorkerBuildV1 } from "./worker-build.js";

type Diagnostics = readonly [ProjectExportWireDiagnosticV1, ...ProjectExportWireDiagnosticV1[]];

/** What the route runs; each step's coded refusal fails the deploy with it. */
export interface ProjectDeployPortV1 {
  /** The project root, named by a fault. */
  readonly root: string;
  /** Whether Deploy can run: a relay, and a SQLite export (the export probe). */
  availability(): Promise<ProjectDeployAvailabilityV1>;
  /**
   * The accepted project's SQLite export as a tree, with the facts of the revision it was made
   * from, or the export's refusal unchanged.
   */
  export(): Promise<ProjectDeployExportV1 | { readonly refused: Diagnostics }>;
  build(exported: ProjectDeployExportV1): Promise<CloudflareWorkerBuildV1>;
  deploy(
    build: CloudflareWorkerBuildV1,
    onStage: (stage: CloudflareDeployStage) => void,
  ): Promise<CloudflareDeploymentV1>;
  /** Update (`updateDeployment`); `uploaded` runs once the new version is up. */
  update(
    build: CloudflareWorkerBuildV1,
    update: CloudflareUpdateV1,
    onStage: (stage: CloudflareDeployStage) => void,
    uploaded: () => void,
  ): Promise<"updated" | "token-refused">;
  /** Delete (`removeDeployment`). */
  remove(removal: CloudflareRemovalV1): Promise<"removed" | "token-refused">;
  /** The list of past deploys. */
  readonly records: DeployRecordStoreV1;
  /** What a list that cannot be read tells the person to do. */
  readonly listRepair: string;
  now(): number;
}

/** One accepted revision's export and the facts the tab build takes from the same revision. */
export interface ProjectDeployExportV1 {
  readonly tree: ReadonlyMap<string, Uint8Array>;
  readonly facts: DeployBuildFactsV1;
  /** The revision the list names the deploy by. */
  readonly acceptedRevisionId: string;
}

export interface ProjectDeployRouteV1 {
  handle(body: Uint8Array | null): Promise<Response>;
}

/** The latest deploy this process ran or deleted; a finished one's row is in the list. */
type Latest =
  | {
      readonly kind: "running";
      readonly deployId: string;
      readonly updates?: string;
      stage: ProjectDeployStageV1;
    }
  | { readonly kind: "deployed"; readonly deployId: string }
  | { readonly kind: "updated"; readonly deployId: string; readonly updates: string }
  | {
      readonly kind: "failed";
      readonly deployId: string;
      readonly updates?: string;
      readonly diagnostics: Diagnostics;
    }
  | { readonly kind: "deleted"; readonly deployId: string };

type LiveRow = Extract<StoredDeployV1, { standing: "available" }>;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function refusal(diagnostics: Diagnostics, status: number): Response {
  const body: ProjectExportRefusalV1 = { revision: 1, outcome: "refused", diagnostics };
  return json(body, status);
}

function shape(reason: "request-shape" | "bound", message: string, status: number): Response {
  const error = new HistoryRequestError(reason, message);
  return refusal(
    [{ code: error.code, fault: error.fault, message: error.message, repair: error.repair }],
    status,
  );
}

/** A command the named deploy's state does not allow. */
function unsupported(message: string): Response {
  const error = new HistoryRequestError("unsupported-operation", message, "deployId");
  return refusal(
    [{ code: error.code, fault: error.fault, message: error.message, repair: error.repair }],
    409,
  );
}

/** A thrown error as one wire diagnostic: its own code when it carries one, else a host fault. */
function diagnosticOf(root: string, error: unknown): ProjectExportWireDiagnosticV1 {
  const coded = error as {
    code?: unknown;
    fault?: unknown;
    message?: unknown;
    repair?: unknown;
  } | null;
  if (
    typeof coded?.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(coded.code) &&
    typeof coded.message === "string" &&
    (coded.fault === "user" || coded.fault === "system")
  ) {
    return {
      code: coded.code,
      fault: coded.fault,
      message: coded.message,
      ...(coded.repair === null || typeof coded.repair !== "object"
        ? {}
        : { repair: coded.repair as Record<string, unknown> }),
    };
  }
  const fault = projectHostFailed(
    root,
    "session-state-failed",
    `deploy failed: ${error instanceof Error ? error.message : String(error)}`,
    error,
  );
  return { code: fault.code, fault: fault.fault, message: fault.message, repair: fault.repair };
}

function interrupted(deployId: string): ProjectDeployStateV1 {
  const error = new CloudflareDeployError(
    "KST_CLOUDFLARE_DEPLOY_INTERRUPTED",
    "system",
    "The deploy was interrupted: the project's service process ended before it finished. Deploy or update again.",
    { id: "retry-after", params: {} },
  );
  return {
    kind: "failed",
    deployId,
    diagnostics: [
      { code: error.code, fault: error.fault, message: error.message, repair: error.repair },
    ],
  };
}

/** A row as the wire shows it: never the token. */
function listed(row: StoredDeployV1): ProjectDeployRecordV1 {
  const { deployId, deployedAt, updatedAt, acceptedRevisionId, url, expiresAt } = row;
  const base = { deployId, deployedAt, updatedAt, acceptedRevisionId, url, expiresAt };
  return row.standing === "available"
    ? { ...base, standing: "available", claimUrl: row.claimUrl }
    : { ...base, standing: row.standing };
}

/** `row` without its token and claim link. */
function ended(row: StoredDeployV1, standing: "expired" | "token-refused"): StoredDeployV1 {
  const { deployId, deployedAt, updatedAt, acceptedRevisionId, url, expiresAt } = row;
  return Object.freeze({
    deployId,
    deployedAt,
    updatedAt,
    acceptedRevisionId,
    url,
    expiresAt,
    standing,
  });
}

/** `rows` with every row past its expiry ended; `rows` itself when none is. */
function expired(rows: readonly StoredDeployV1[], now: number): readonly StoredDeployV1[] {
  const past = (row: StoredDeployV1) => row.standing === "available" && now >= row.expiresAt;
  return rows.some(past) ? rows.map((row) => (past(row) ? ended(row, "expired") : row)) : rows;
}

/**
 * `rows` with `row` first. Past `PROJECT_DEPLOY_LIST_MAX` rows the oldest ended rows leave; a live
 * row never does, so live rows alone can make the list longer.
 */
function prepend(rows: readonly StoredDeployV1[], row: StoredDeployV1): StoredDeployV1[] {
  const next = [row, ...rows];
  for (let at = next.length - 1; next.length > PROJECT_DEPLOY_LIST_MAX && at > 0; at--)
    if (next[at]!.standing !== "available") next.splice(at, 1);
  return next;
}

/** A list that cannot be read, as a host fault that says how to clear it (`listRepair`). */
function listUnreadable(root: string, listRepair: string, error: unknown): Error {
  return projectHostFailed(
    root,
    "session-state-failed",
    `${error instanceof Error ? error.message : String(error)}; ${listRepair}`,
    error,
  );
}

/** How a person clears a list that cannot be read: natively its file is theirs to delete. */
function listRepairOf(root: string, browserRuntime: boolean): string {
  return browserRuntime
    ? "Reset clears it, and with it the whole project: its history, sources, database and accounts, the conversations, installed packages and the .env file; the Pi login stays"
    : `delete ${projectDeployRecordsPath(root)} to clear it; a live deploy then expires on its own`;
}

/** A list save that failed, as the status reports it. */
function unsavedOf(root: string, error: unknown): ProjectExportWireDiagnosticV1 {
  // The storage error's own code (a KST_ code, or a Node one such as ENOSPC) leads its message.
  const code = (error as { code?: unknown } | null)?.code;
  const detail = `${typeof code === "string" ? `${code}: ` : ""}${error instanceof Error ? error.message : String(error)}`;
  const fault = projectHostFailed(
    root,
    "session-state-failed",
    `the deploy list could not be saved: ${detail}; Karst saves it again at the next status read, and a reload before then shows the list as it was`,
    error,
  );
  return { code: fault.code, fault: fault.fault, message: fault.message, repair: fault.repair };
}

export function createProjectDeployRoute(port: ProjectDeployPortV1): ProjectDeployRouteV1 {
  let latest: Latest | null = null;
  /** The last run's outcome: a Delete takes `latest`, and an update's id is in no list. */
  let lastRun: Latest | null = null;
  /**
   * The list, read once. One service process runs per project (in the browser runtime one tab holds
   * the runtime lock), so this process is the file's only writer and the list in memory is the list.
   */
  let loaded: Promise<StoredDeployV1[]> | undefined;
  let list: StoredDeployV1[] | null = null;
  /** Bumped by each change; the file holds the list once a save of the current version lands. */
  let version = 0;
  let savedVersion = 0;
  /** Why the latest save failed, while the file is behind the list. */
  let unsaved: ProjectExportWireDiagnosticV1 | null = null;
  let saving: Promise<void> = Promise.resolve();
  let savesQueued = 0;
  /** Deletes running, by deploy; a second Delete of the same deploy joins its first. */
  const deleting = new Map<string, Promise<ProjectExportWireDiagnosticV1 | undefined>>();

  /** Writes the list as it is when the write starts, after the writes queued before it. */
  const save = (): Promise<void> => {
    savesQueued += 1;
    saving = saving.then(async () => {
      try {
        if (list === null || savedVersion === version) return;
        const at = version;
        await port.records.write([...list]);
        savedVersion = at;
        if (savedVersion === version) unsaved = null;
      } catch (error) {
        unsaved = unsavedOf(port.root, error);
      } finally {
        savesQueued -= 1;
      }
    });
    return saving;
  };
  /** The list; a row past its expiry loses its token as the list loads. */
  const records = (): Promise<StoredDeployV1[]> => {
    loaded ??= port.records.read().then(
      async (rows) => {
        const swept = expired(rows, port.now());
        list = [...swept];
        if (swept !== rows) {
          version += 1;
          await save();
        }
        return list;
      },
      (error: unknown) => {
        loaded = undefined;
        throw listUnreadable(port.root, port.listRepair, error);
      },
    );
    return loaded;
  };
  /** Applies `edit` to the list, rows past their expiry ended, and saves it. */
  const change = async (
    edit: (rows: readonly StoredDeployV1[]) => readonly StoredDeployV1[],
  ): Promise<void> => {
    const rows = await records();
    const next = expired(edit(rows), port.now());
    if (next === rows) return;
    rows.splice(0, rows.length, ...next);
    version += 1;
    await save();
  };
  /** Erases the token and claim link of every row past its expiry. */
  const expire = (): Promise<void> => change((rows) => rows);

  /** The probe's answer; a probe that throws makes Deploy unavailable with its fault. */
  const availability = async (): Promise<ProjectDeployAvailabilityV1> => {
    try {
      return await port.availability();
    } catch (error) {
      return { available: false, diagnostic: diagnosticOf(port.root, error) };
    }
  };
  /**
   * The status reply. While a deploy runs Deploy cannot start, so its polls skip the export probe
   * and report Deploy available, as it was when the deploy started.
   */
  const status = async (deployId?: string): Promise<ProjectDeployStatusV1> => {
    // The latest deploy as it is now: a Deploy's reply shows the deploy it started running.
    const at = latest === null ? null : { ...latest };
    await expire();
    // A list the file is behind on, with no save under way, is saved again.
    if (savesQueued === 0 && savedVersion !== version) await save();
    const rows = await records();
    const named = (): ProjectDeployStateV1 => {
      if (at?.deployId === deployId) return at!;
      if (lastRun?.deployId === deployId && lastRun!.kind !== "deployed") return lastRun!;
      return rows.some((row) => row.deployId === deployId)
        ? { kind: "deployed", deployId: deployId! }
        : interrupted(deployId!);
    };
    return {
      revision: 3,
      outcome: "deploy-status",
      availability: at?.kind === "running" ? { available: true } : await availability(),
      deploy: deployId === undefined ? (at ?? { kind: "idle" }) : named(),
      deploys: rows.map(listed),
      ...(unsaved === null ? {} : { unsaved }),
    };
  };

  /**
   * Runs a recorded deploy, or the update of `target`; its outcome replaces it only while it is still
   * the latest.
   */
  const run = async (
    running: Extract<Latest, { kind: "running" }>,
    target?: { readonly row: LiveRow; readonly resetData: boolean },
  ): Promise<void> => {
    const updates = target === undefined ? {} : { updates: target.row.deployId };
    const stage = (next: ProjectDeployStageV1) => {
      running.stage = next;
    };
    const settle = (outcome: Latest) => {
      lastRun = outcome;
      if (latest === running) latest = outcome;
    };
    // Its own frame, so the exported tree is let go once the build has it, before the upload.
    const exportAndBuild = async (): Promise<
      | {
          readonly build: CloudflareWorkerBuildV1;
          readonly acceptedRevisionId: string;
          readonly migrations: readonly ExportedMigration[];
        }
      | { readonly refused: Diagnostics }
    > => {
      const exported = await port.export();
      if ("refused" in exported) return exported;
      stage("building");
      return {
        build: await port.build(exported),
        acceptedRevisionId: exported.acceptedRevisionId,
        migrations: exportedMigrations(exported.tree),
      };
    };
    try {
      const built = await exportAndBuild();
      if ("refused" in built) {
        settle({
          kind: "failed",
          deployId: running.deployId,
          ...updates,
          diagnostics: built.refused,
        });
        return;
      }
      const migrationTag = migrationTagOf(built.build);
      if (target !== undefined) {
        const { row } = target;
        const edited = (edit: (live: LiveRow) => StoredDeployV1) =>
          change((rows) =>
            rows.map((at) =>
              at.deployId === row.deployId && at.standing === "available" ? edit(at) : at,
            ),
          );
        // The row names the running version even when its database then fails.
        let saved: Promise<unknown> = Promise.resolve();
        const uploaded = () => {
          saved = edited((live) =>
            Object.freeze({
              ...live,
              updatedAt: port.now(),
              acceptedRevisionId: built.acceptedRevisionId,
            }),
          );
        };
        let outcome: "updated" | "token-refused";
        try {
          outcome = await port.update(
            built.build,
            {
              removal: row.removal,
              migrationTag: row.migrationTag,
              migrations: built.migrations,
              resetData: target.resetData,
            },
            stage,
            uploaded,
          );
        } finally {
          await saved;
        }
        if (outcome === "token-refused") {
          await edited((live) => ended(live, "token-refused"));
          throw updateUnavailable("it was claimed, or its account is gone");
        }
        settle({ kind: "updated", deployId: running.deployId, updates: row.deployId });
        return;
      }
      const deployment = await port.deploy(built.build, stage);
      const row: StoredDeployV1 = Object.freeze({
        deployId: running.deployId,
        deployedAt: port.now(),
        updatedAt: null,
        acceptedRevisionId: built.acceptedRevisionId,
        url: deployment.url,
        expiresAt: deployment.expiresAt,
        standing: "available",
        claimUrl: deployment.claimUrl,
        removal: deployment.removal,
        migrationTag,
      });
      // The row is in the list before the deploy reads as deployed. A failed save keeps it in
      // memory, and the status reports it until a later save lands.
      await change((rows) => prepend(rows, row));
      settle({ kind: "deployed", deployId: running.deployId });
    } catch (error) {
      settle({
        kind: "failed",
        deployId: running.deployId,
        ...updates,
        diagnostics: [diagnosticOf(port.root, error)],
      });
    }
  };

  /** Delete: removes a listed, available deploy's Worker and database, then its row. */
  const remove = async (deployId: string): Promise<Response> => {
    await expire();
    const target = (await records()).find((row) => row.deployId === deployId);
    if (target?.standing !== "available") return json(await status());
    if (latest?.kind === "running" && latest.updates === deployId)
      return unsupported("This deploy is being updated; delete it when the update ends.");
    let running = deleting.get(deployId);
    if (running === undefined) {
      running = port
        .remove(target.removal)
        .then(
          async (outcome) => {
            if (outcome === "removed") {
              // A deploy or update running meanwhile keeps its slot.
              if (latest?.kind !== "running") latest = { kind: "deleted", deployId };
              await change((rows) => rows.filter((row) => row.deployId !== deployId));
            } else
              await change((rows) =>
                rows.map((row) => (row.deployId === deployId ? ended(row, "token-refused") : row)),
              );
            return undefined;
          },
          (error: unknown) => diagnosticOf(port.root, error),
        )
        .finally(() => deleting.delete(deployId));
      deleting.set(deployId, running);
    }
    const failure = await running;
    return failure === undefined ? json(await status()) : refusal([failure], 409);
  };

  /** Remove from list: drops an ended row; Cloudflare is not called. A live row is Delete's. */
  const forget = async (deployId: string): Promise<Response> => {
    await expire();
    if ((await records()).some((row) => row.deployId === deployId && row.standing === "available"))
      return unsupported(
        "Remove from list takes an expired or claimed deploy; Delete removes a live one.",
      );
    await change((rows) =>
      rows.some((row) => row.deployId === deployId)
        ? rows.filter((row) => row.deployId !== deployId)
        : rows,
    );
    return json(await status());
  };

  return {
    async handle(body) {
      if (body === null) return shape("request-shape", "Project deploy requires POST JSON.", 415);
      let command: ProjectDeployCommandV1;
      try {
        if (body.byteLength > PROJECT_DEPLOY_COMMAND_MAX_BYTES)
          return shape("bound", "Project deploy command is too large.", 413);
        command = parseProjectDeployCommandV1(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)) as unknown,
        );
      } catch {
        return shape("request-shape", "Project deploy command has an invalid shape.", 400);
      }
      try {
        if (command.kind === "status") return json(await status(command.deployId));
        if (command.kind === "delete") return await remove(command.deployId);
        if (command.kind === "forget") return await forget(command.deployId);
        if (latest?.kind === "running") return json(await status(), 202);
        // Recorded before any await, so a concurrent Deploy or Update joins this one.
        const previous = latest;
        const running: Extract<Latest, { kind: "running" }> = {
          kind: "running",
          deployId: crypto.randomUUID(),
          ...(command.kind === "update" ? { updates: command.deployId } : {}),
          stage: "exporting",
        };
        latest = running;
        try {
          // A list it cannot read refuses Deploy, whose row would have nowhere to go.
          await records();
        } catch (error) {
          if (latest === running) latest = previous;
          throw error;
        }
        let target: { readonly row: LiveRow; readonly resetData: boolean } | undefined;
        if (command.kind === "update") {
          const back = () => {
            if (latest === running) latest = previous;
          };
          if (deleting.has(command.deployId)) {
            back();
            return unsupported("This deploy is being deleted.");
          }
          await expire();
          const row = (await records()).find((at) => at.deployId === command.deployId);
          if (row?.standing !== "available") {
            back();
            return json(await status());
          }
          target = { row, resetData: command.resetData === true };
        }
        const probed = await availability();
        if (!probed.available) {
          if (latest === running) latest = previous;
          return refusal([probed.diagnostic], 409);
        }
        void run(running, target);
        return json(await status(), 202);
      } catch (error) {
        const diagnostic = diagnosticOf(port.root, error);
        return refusal([diagnostic], diagnostic.fault === "system" ? 500 : 409);
      }
    },
  };
}

/**
 * The route's port: the local export in SQLite mode, the Worker build, the deploy client over the
 * service process's `fetch` (in the browser runtime relay-routed for `api.cloudflare.com`), and the
 * list in the project's Secrets folder.
 */
export function projectDeployPort(
  input: Readonly<{
    exportRoute: ProjectExportRouteV1;
    browserRuntime: boolean;
    /** Whether the page configured a relay (`HostNetworkFacts.nodeEgress`). */
    nodeEgress: boolean;
    fetch: CloudflareDeployFetch;
    /**
     * The current accepted revision: its selector, which the export names, its build facts, its
     * `"use transaction"` functions, which make Deploy unavailable, and the `PUBLIC_` values of
     * the release the preview serves for it (null when the preview serves no release or another
     * revision's, which also makes Deploy unavailable).
     */
    revision(): Promise<
      Readonly<{
        selector: NonNullable<ProjectExportRequestV1["selector"]>;
        facts(publicEnvironment: Readonly<Record<string, string>>): DeployBuildFactsV1;
        transactions: readonly AcceptedTransactionSiteV1[];
        servedPublicEnvironment: Readonly<Record<string, string>> | null;
      }>
    >;
    /** The Worker build (`buildCloudflareWorkerOffThread`). */
    build: ProjectDeployPortV1["build"];
    solve?: (challenge: PowChallenge) => Promise<PowSolution>;
  }>,
): ProjectDeployPortV1 {
  const { exportRoute } = input;
  return Object.freeze({
    root: exportRoute.root,
    availability: async (): Promise<ProjectDeployAvailabilityV1> => {
      if (!input.nodeEgress) {
        return {
          available: false,
          diagnostic: diagnosticOf(exportRoute.root, deployNetworkUnavailable()),
        };
      }
      const sqlite = (await exportRoute.availability()).modes.sqlite;
      if (!sqlite.available) return { available: false, diagnostic: sqlite.diagnostic };
      const revision = await input.revision();
      const [site] = revision.transactions;
      if (site !== undefined)
        return {
          available: false,
          diagnostic: diagnosticOf(exportRoute.root, transactionOnCloudflare(site)),
        };
      return revision.servedPublicEnvironment === null
        ? { available: false, diagnostic: diagnosticOf(exportRoute.root, releaseNotServed()) }
        : { available: true };
    },
    export: async () => {
      const revision = await input.revision();
      // Served may have changed since the probe: never build without the preview's values.
      const publicEnvironment = revision.servedPublicEnvironment;
      if (publicEnvironment === null)
        return { refused: [diagnosticOf(exportRoute.root, releaseNotServed())] as const };
      const outcome = await exportRoute.export("sqlite", revision.selector);
      return outcome.outcome === "refused"
        ? { refused: outcome.diagnostics }
        : {
            tree: await exportedTree(exportRoute.root, outcome),
            facts: revision.facts(publicEnvironment),
            acceptedRevisionId: revision.selector.acceptedRevisionId,
          };
    },
    build: input.build,
    deploy: (build: CloudflareWorkerBuildV1, onStage: (stage: CloudflareDeployStage) => void) =>
      deployToTemporaryAccount(build, {
        fetch: input.fetch,
        relayed: input.browserRuntime,
        solve: input.solve ?? solveChallengeOffThread,
        onStage,
      }),
    update: (
      build: CloudflareWorkerBuildV1,
      update: CloudflareUpdateV1,
      onStage: (stage: CloudflareDeployStage) => void,
      uploaded: () => void,
    ) =>
      updateDeployment(
        build,
        update,
        {
          fetch: input.fetch,
          relayed: input.browserRuntime,
          solve: input.solve ?? solveChallengeOffThread,
          onStage,
        },
        uploaded,
      ),
    remove: (removal: CloudflareRemovalV1) =>
      removeDeployment(removal, { fetch: input.fetch, relayed: input.browserRuntime }),
    records: fileDeployRecordStore(projectDeployRecordsPath(exportRoute.root)),
    listRepair: listRepairOf(exportRoute.root, input.browserRuntime),
    now: () => Date.now(),
  });
}

/** The current accepted revision as Deploy reads it (`projectDeployPort`'s `revision`). */
export type DeployRevisionV1 = Awaited<
  ReturnType<Parameters<typeof projectDeployPort>[0]["revision"]>
>;

/**
 * The current accepted revision `reader` holds, with the `PUBLIC_` values of `served` only when it
 * is that revision's release and knows them (an absent `publicEnvironment` is unknown).
 */
export async function deployRevisionV1(
  root: string,
  reader: Pick<AcceptedHistoryEjectReader, "currentSelector" | "loadAcceptedRevisionMaterial">,
  served:
    | Pick<ProjectPromotionRecord, "acceptedRevisionId" | "acceptedRecordId" | "publicEnvironment">
    | null
    | undefined,
): Promise<DeployRevisionV1> {
  const current = reader.currentSelector();
  if (current === null)
    throw projectHostFailed(root, "session-state-failed", "Deploy requires an accepted project");
  const selector = Object.freeze({
    acceptedRevisionId: current.acceptedRevisionId,
    acceptedRecordId: current.acceptedRecordId,
  });
  const loaded = await reader.loadAcceptedRevisionMaterial(selector);
  return Object.freeze({
    selector,
    facts: (publicEnvironment: Readonly<Record<string, string>>) =>
      deployBuildFactsV1(loaded, publicEnvironment),
    transactions: deployTransactionSitesV1(loaded),
    servedPublicEnvironment:
      served?.acceptedRevisionId === selector.acceptedRevisionId &&
      served.acceptedRecordId === selector.acceptedRecordId
        ? (served.publicEnvironment ?? null)
        : null,
  });
}

/** KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE for the revision's first `"use transaction"` function. */
function transactionOnCloudflare(site: AcceptedTransactionSiteV1): CloudflareDeployError {
  const name = site.name === null ? "a server function" : site.name;
  return new CloudflareDeployError(
    "KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE",
    "user",
    `"use transaction" on ${name} in ${site.file} asks for a transaction a Cloudflare Worker cannot hold; remove it, and the function saves its writes when it returns`,
    { id: "remove-transaction-directive", params: {} },
  );
}

/**
 * KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED: the build takes its `PUBLIC_` values from the release
 * the preview serves for the accepted revision, and there is none.
 */
function releaseNotServed(): CloudflareDeployError {
  return new CloudflareDeployError(
    "KST_CLOUDFLARE_DEPLOY_RELEASE_NOT_SERVED",
    "system",
    "Deploy builds the latest accepted revision with the public environment values its preview serves, and the preview serves no release of that revision: return the preview to the latest revision, or wait until it shows the latest change, then deploy",
    { id: "retry-after", params: {} },
  );
}
