import {
  resolveAcceptedHistoryForRequest,
  resolveAcceptedHistory,
  type AcceptedHistoryActivationRow,
  type AcceptedHistoryReadPort,
  type AcceptedHistoryRequestReadPort,
  type AcceptedHistorySelector,
  type ResolvedAcceptedHistory,
} from "./replay/accepted-history-resolver.js";
import type { AcceptedProjectHistoryReadOnly } from "@karst/authoring/accepted-project-history";
import {
  nodeProjectRootFileSystem,
  openProjectAcceptedHistoryReadOnly,
  validateProjectRoot,
  type ProjectRootFileSystem,
  type ValidatedProjectRoot,
} from "@karst/project-service";

export const ACCEPTED_HISTORY_REPLAY_USAGE =
  "karst replay accepted <projectId> (--request <requestId> | --session <session> --epoch <epoch> --sequence <seq> --head-project <npr2-id> --revision <id> --record <id>)";

export interface AcceptedHistoryReplayRequest {
  readonly history: AcceptedHistoryReadPort;
  readonly selector: AcceptedHistorySelector;
}

/** The accepted occurrence a request served under, selected by its record's version. */
export interface AcceptedHistoryReplayForRequest {
  readonly history: AcceptedHistoryReadPort;
  readonly activations: AcceptedHistoryRequestReadPort;
  readonly requestId: string;
}

export type AcceptedHistoryReplayResult =
  | { readonly kind: "resolved"; readonly resolution: ResolvedAcceptedHistory }
  | { readonly kind: "refused"; readonly code: string; readonly message: string };

/**
 * Read-only public history composition for the command-line caller.  The
 * resolver receives only the verified-material load; durability/object
 * methods do not cross this boundary.
 */
interface AcceptedHistoryReadOnlyOpen {
  readonly currentSelector: () =>
    | Promise<AcceptedHistorySelector | null>
    | AcceptedHistorySelector
    | null;
  readonly history: AcceptedHistoryReadPort;
  readonly close?: () => Promise<void> | void;
}

interface AcceptedHistoryActivationOpen {
  readonly activations: AcceptedHistoryRequestReadPort;
  readonly close?: () => Promise<void> | void;
}

export type AcceptedHistoryLineage = Readonly<{
  readonly sessionId: string;
  readonly walEpoch: string;
}>;

export interface AcceptedHistoryReplayCliDependencies {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly stdout?: { readonly write: (text: string) => void };
  readonly stderr?: { readonly write: (text: string) => void };
  /** Already-open reader supplied by the canonical archive owner. */
  readonly openHistory?: (
    projectId: string,
  ) => Promise<AcceptedHistoryReadOnlyOpen> | AcceptedHistoryReadOnlyOpen;
  /** Test/alternate composition seam. Production opens Postgres from env. */
  readonly openActivations?: (
    tenantId: string,
    lineage: AcceptedHistoryLineage,
  ) => Promise<AcceptedHistoryActivationOpen> | AcceptedHistoryActivationOpen;
}

export interface AcceptedHistoryReplayProjectDependencies {
  readonly cwd: string;
  readonly projectFs: ProjectRootFileSystem;
  readonly openProjectHistory: (
    project: ValidatedProjectRoot,
  ) => Promise<AcceptedProjectHistoryReadOnly>;
}

/** Production root-bound reader composition, shared only to verify the bin boundary. */
export function nodeAcceptedHistoryReplayDependencies(
  dependencies: AcceptedHistoryReplayProjectDependencies = {
    cwd: process.cwd(),
    projectFs: nodeProjectRootFileSystem,
    openProjectHistory: openProjectAcceptedHistoryReadOnly,
  },
): Pick<AcceptedHistoryReplayCliDependencies, "openHistory"> {
  return Object.freeze({
    async openHistory(projectId: string): Promise<AcceptedHistoryReadOnlyOpen> {
      const project = await validateProjectRoot(dependencies.cwd, dependencies.projectFs);
      const history = await dependencies.openProjectHistory(project);
      const current = history.currentSelector();
      if (current === null || current.head.projectId !== projectId) {
        await history.close();
        throw new Error(
          current === null
            ? "accepted replay project assertion requires a current accepted head"
            : "accepted replay project assertion differs from the current accepted project",
        );
      }
      return Object.freeze({
        currentSelector: () => history.currentSelector(),
        history,
        close: () => history.close(),
      });
    },
  });
}

interface AcceptedActivationQueryClient {
  query(sql: string, values?: readonly unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}

function activationRow(value: unknown): AcceptedHistoryActivationRow | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null)
    throw new Error("activation row is not an object");
  const row = value as Record<string, unknown>;
  let acceptedHead = row.acceptedHead;
  if (typeof acceptedHead === "string") {
    try {
      acceptedHead = JSON.parse(acceptedHead) as unknown;
    } catch {
      throw new Error("activation accepted head is not JSON");
    }
  }
  return Object.freeze({
    v: row.v as string,
    acceptedHead: acceptedHead as AcceptedHistorySelector["head"],
    acceptedRevisionId: row.acceptedRevisionId as AcceptedHistorySelector["acceptedRevisionId"],
    acceptedRecordId: row.acceptedRecordId as AcceptedHistorySelector["acceptedRecordId"],
  });
}

/**
 * Bind request and activation lookup to one tenant and accepted-history
 * lineage. Activations order by `activatedSeq`, assigned under the tenant's
 * activation lock; no substrate position orders them against request records.
 */
export function acceptedHistoryPgActivationPort(
  client: Pick<AcceptedActivationQueryClient, "query">,
  tenantId: string,
  lineage: AcceptedHistoryLineage,
): AcceptedHistoryRequestReadPort {
  return Object.freeze({
    async servingVersionOf(requestId: string) {
      // A request a server preview served ran a candidate's code on its views, not the version its
      // `v` names: it has no accepted occurrence to replay.
      const result = await client.query(
        `select distinct v
           from karst.request_records
          where "tenantId"=$1
            and "requestId"=$2
            and coalesce(pin->>'source', '') <> 'preview'`,
        [tenantId, requestId],
      );
      if (result.rows.length > 1) {
        throw new Error(`request ${requestId} has records naming different versions`);
      }
      const row = result.rows[0] as { readonly v?: unknown } | undefined;
      if (row === undefined) return undefined;
      if (typeof row.v !== "string") throw new Error("request record version is not text");
      return row.v;
    },
    async forVersion(version: string) {
      const result = await client.query(
        `select "moduleId" as v, "acceptedHead", "acceptedRevisionId", "acceptedRecordId"
           from karst.version_activations
          where "tenantId"=$1
            and "acceptedHead"->>'sessionId'=$2
            and "acceptedHead"->>'walEpoch'=$3
            and "moduleId"=$4
          order by "activatedSeq" desc
          limit 1`,
        [tenantId, lineage.sessionId, lineage.walEpoch, version],
      );
      return activationRow(result.rows[0]);
    },
  });
}

async function openAcceptedHistoryActivations(
  env: Readonly<Record<string, string | undefined>>,
  tenantId: string,
  lineage: AcceptedHistoryLineage,
): Promise<AcceptedHistoryActivationOpen> {
  const connectionString = env.DATABASE_URL;
  const componentNames = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;
  if (
    (connectionString === undefined || connectionString.length === 0) &&
    componentNames.some((name) => env[name] === undefined || env[name]!.length === 0)
  ) {
    throw new Error(
      "DATABASE_URL or PGHOST, PGPORT, PGUSER, PGPASSWORD, and PGDATABASE are required for --request",
    );
  }
  const port = Number(env.PGPORT);
  if (
    (connectionString === undefined || connectionString.length === 0) &&
    (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
  ) {
    throw new Error("PGPORT must be an integer from 1 through 65535 for --request");
  }
  const { Client } = await import("pg");
  const client = new Client(
    connectionString !== undefined && connectionString.length > 0
      ? { connectionString }
      : {
          host: env.PGHOST,
          port,
          user: env.PGUSER,
          password: env.PGPASSWORD,
          database: env.PGDATABASE,
        },
  ) as unknown as AcceptedActivationQueryClient & { connect(): Promise<void> };
  await client.connect();
  return Object.freeze({
    activations: acceptedHistoryPgActivationPort(client, tenantId, lineage),
    close: () => client.end(),
  });
}

/** Resolve an already-composed exact accepted selector for API callers. */
export async function runAcceptedHistoryReplay(
  request: AcceptedHistoryReplayRequest,
): Promise<AcceptedHistoryReplayResult> {
  try {
    return Object.freeze({
      kind: "resolved" as const,
      resolution: await resolveAcceptedHistory(request.history, request.selector),
    });
  } catch (error) {
    return Object.freeze({
      kind: "refused" as const,
      code:
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { readonly code: unknown }).code)
          : "KST_REPLAY_FAILED",
      message: error instanceof Error ? error.message : "accepted history could not be resolved",
    });
  }
}

/**
 * Resolve the accepted occurrence a request served under. The activation index
 * supplies only the full selector; history remains the sole source of accepted
 * records and admitted closure bytes.
 */
export async function runAcceptedHistoryReplayForRequest(
  request: AcceptedHistoryReplayForRequest,
): Promise<AcceptedHistoryReplayResult> {
  try {
    return Object.freeze({
      kind: "resolved" as const,
      resolution: await resolveAcceptedHistoryForRequest(
        request.history,
        request.activations,
        request.requestId,
      ),
    });
  } catch (error) {
    return Object.freeze({
      kind: "refused" as const,
      code:
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { readonly code: unknown }).code)
          : "KST_REPLAY_FAILED",
      message: error instanceof Error ? error.message : "accepted history could not be resolved",
    });
  }
}

function valueAfter(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${flag} requires a value`);
  return value;
}

type ParsedAcceptedReplay =
  | {
      readonly kind: "selector";
      readonly projectId: string;
      readonly selector: AcceptedHistorySelector;
    }
  | { readonly kind: "request"; readonly projectId: string; readonly requestId: string };

function parseAcceptedSelector(argv: readonly string[]): ParsedAcceptedReplay {
  let projectId: string | undefined;
  let requestId: string | undefined;
  let sessionId: string | undefined;
  let walEpoch: string | undefined;
  let sequence: string | undefined;
  let headProjectId: string | undefined;
  let acceptedRevisionId: string | undefined;
  let acceptedRecordId: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith("--")) {
      if (projectId !== undefined) throw new Error(`unexpected argument ${argument}`);
      projectId = argument;
      continue;
    }
    const next = (): string => valueAfter(argv, index++, argument);
    switch (argument) {
      case "--project":
      case "--project-id":
        projectId = next();
        break;
      case "--request":
        requestId = next();
        break;
      case "--session":
        sessionId = next();
        break;
      case "--epoch":
        walEpoch = next();
        break;
      case "--sequence":
      case "--seq":
      case "--head-seq":
        sequence = next();
        break;
      case "--head-project":
        headProjectId = next();
        break;
      case "--revision":
        acceptedRevisionId = next();
        break;
      case "--record":
        acceptedRecordId = next();
        break;
      default:
        throw new Error(`unknown option ${argument}`);
    }
  }
  if (projectId === undefined) {
    throw new Error(ACCEPTED_HISTORY_REPLAY_USAGE);
  }
  const exactValues = [
    sessionId,
    walEpoch,
    sequence,
    headProjectId,
    acceptedRevisionId,
    acceptedRecordId,
  ];
  if (requestId !== undefined) {
    if (exactValues.some((field) => field !== undefined)) {
      throw new Error("--request cannot be combined with an exact accepted selector");
    }
    return Object.freeze({ kind: "request" as const, projectId, requestId });
  }
  if (exactValues.some((field) => field === undefined))
    throw new Error(ACCEPTED_HISTORY_REPLAY_USAGE);
  const seq = Number(sequence);
  if (!Number.isSafeInteger(seq) || seq < 0)
    throw new Error("--sequence must be a non-negative safe integer");
  return Object.freeze({
    kind: "selector" as const,
    projectId,
    selector: Object.freeze({
      head: Object.freeze({
        sessionId: sessionId!,
        walEpoch: walEpoch!,
        seq,
        projectId: headProjectId as AcceptedHistorySelector["head"]["projectId"],
      }),
      acceptedRevisionId: acceptedRevisionId as AcceptedHistorySelector["acceptedRevisionId"],
      acceptedRecordId: acceptedRecordId as AcceptedHistorySelector["acceptedRecordId"],
    }),
  });
}

/** Actual `karst replay accepted <projectId> ...` command dispatch. */
export async function runAcceptedHistoryReplayCli(
  argv: readonly string[],
  dependencies: AcceptedHistoryReplayCliDependencies = {},
): Promise<number> {
  const stdout = dependencies.stdout ?? process.stdout;
  const stderr = dependencies.stderr ?? process.stderr;
  let parsed: ParsedAcceptedReplay;
  try {
    parsed = parseAcceptedSelector(argv);
  } catch (error) {
    stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const env = dependencies.env ?? process.env;
  const openHistory =
    dependencies.openHistory ?? nodeAcceptedHistoryReplayDependencies().openHistory!;
  if (parsed.kind === "request") {
    if (env.KARST_TENANT_ID === undefined || env.KARST_TENANT_ID.length === 0) {
      stderr.write("KARST_TENANT_ID is required for accepted replay --request\n");
      return 2;
    }
    const hasConnectionString = env.DATABASE_URL !== undefined && env.DATABASE_URL.length > 0;
    const hasComponents = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"].every(
      (name) => env[name] !== undefined && env[name]!.length > 0,
    );
    if (dependencies.openActivations === undefined && !hasConnectionString && !hasComponents) {
      stderr.write(
        "DATABASE_URL or PGHOST, PGPORT, PGUSER, PGPASSWORD, and PGDATABASE are required for --request\n",
      );
      return 2;
    }
  }
  let opened: AcceptedHistoryReadOnlyOpen | undefined;
  let activationOpen: AcceptedHistoryActivationOpen | undefined;
  try {
    opened = await openHistory(parsed.projectId);
    const result =
      parsed.kind === "selector"
        ? await runAcceptedHistoryReplay({ history: opened.history, selector: parsed.selector })
        : await (async () => {
            const tenantId = env.KARST_TENANT_ID!;
            const current = await opened!.currentSelector();
            if (current === null) {
              throw new Error("accepted replay --request requires an accepted history head");
            }
            const lineage = Object.freeze({
              sessionId: current.head.sessionId,
              walEpoch: current.head.walEpoch,
            });
            activationOpen =
              dependencies.openActivations === undefined
                ? await openAcceptedHistoryActivations(env, tenantId, lineage)
                : await dependencies.openActivations(tenantId, lineage);
            return runAcceptedHistoryReplayForRequest({
              history: opened!.history,
              activations: activationOpen.activations,
              requestId: parsed.requestId,
            });
          })();
    if (result.kind === "refused") {
      stderr.write(`${result.code}: ${result.message}\n`);
      return 1;
    }
    stdout.write(
      `${JSON.stringify({
        kind: "accepted-replay",
        selector: result.resolution.selector,
        acceptedRevisionId: result.resolution.accepted.acceptedRevisionId,
        acceptedRecordId: result.resolution.accepted.acceptedRecordId,
        ...(result.resolution.activation === undefined
          ? {}
          : { servingVersion: result.resolution.activation.v }),
      })}\n`,
    );
    return 0;
  } catch (error) {
    stderr.write(`KST_REPLAY_FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    await activationOpen?.close?.();
    await opened?.close?.();
  }
}
