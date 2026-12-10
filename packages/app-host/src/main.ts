// Serve-time process entry. Parse env (never log secrets), apply
// package-owned control-plane DDL, restore `getActive()`, validate/activate
// the injected production selector, then listen. Composition root — tests
// drive `ServerHost` with injected seams, not this module.

import { projectShapeOnce } from "./project-shape-once.js";
import { constants } from "node:fs";
import { open, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { Pool } from "pg";
import type { ProcessIdentity } from "@karst/os";
import {
  browserModuleRuntimeRoot,
  readValidatedBrowserRuntimeProfile,
} from "@karst/os/browser-profile";
import { nodeOwnedDirectory, nodeProcessIdentity } from "@karst/os/node";

import { STORAGE_ENABLED, flagEnabled } from "./feature-flags.js";
import type { EntityStatement } from "@karst/nf-core";
import { KARST_SCHEMA_NAME, type ActivationInput } from "@karst/db/shape";
import {
  PgSigningKeyStore,
  SIGNING_KEY_DDL,
  generateKeyRow,
  latestKey,
  type SigningKeyStore,
} from "./storage/signing-key.js";
import {
  PgByteaStorageProvider,
  STORAGE_DDL,
  StorageTransactionCoordinator,
  StorageSweeper,
  type StorageProvider,
} from "./storage/index.js";
import { mintInvocationId, systemFault4724 } from "@karst/server-operation/host";

import {
  FsArtifactStore,
  IMAGE_POINTER_KEY,
  openArtifactDirectory,
  readArtifactRegularFile,
} from "./artifact-store.js";
import {
  applyAnonymousPerimeterDdl,
  PgAnonymousPerimeterRecordStore,
} from "./anonymous-perimeter-record-store.js";
import { releaseModuleRuntimeRoot, type ModuleBundlerProvider } from "./module-executor.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "./invocation-journal-pg.js";
import { ArtifactStoreError } from "./artifact-store.js";
import { createPgDatabasePort, type DatabasePort } from "./database-port.js";
import {
  preflightProductionProjectShapeActivation,
  requireProductionActivationInputForArtifact,
  refuseParallelProductionActivationSelector,
  runProductionProjectShapeLifecycle,
  sourceProductionActivationInput,
} from "./shape-activation.js";
import type { ShapeActivationTransition } from "./shape-database.js";
import type { VersionActivationWriteCheckpoint } from "./physical-database.js";
import {
  ServerHost,
  querySnapshotAttemptForHost,
  querySnapshotFaultForHost,
  type HostConfig,
  type HostInternalDiagnostic,
} from "./host.js";
import {
  validateAnonymousPerimeterConfig,
  type AnonymousPerimeterConfigRefusal,
  type AnonymousPerimeterIdentityRefusal,
} from "./local-anonymous-perimeter.js";
import {
  createOperationInvocationService,
  type OperationInvocationResponse,
  type OperationInvocationService,
} from "./operation-ingress.js";
import type { ReplayInvokeResultV1 } from "./replay-invoke-protocol.js";
import {
  createServerOperationRuntime,
  type HandlerFailureReport,
  type ServerOperationRuntime,
} from "./server-operation-runtime.js";
import {
  escapeHandlerFailureText,
  shapeActivatedFailure,
} from "./project-service-child-channels.js";
import type { PinnedVersion } from "./serving-state.js";
import type { StorageQuotaConfig } from "./storage-lane.js";
import {
  ownProductionHostPublicationRecord,
  productionHostBootFromProof,
  productionHostBootFault,
  SERVER_SUCCESSOR_FILE,
  verifyProductionHostBootEnvelope,
  verifyServerSuccessorDigest,
  type ProductionHostBootIdentityV1,
  type VerifiedProductionHostBootProof,
} from "./production-host-boot.js";

async function readExactRegularFile(path: string, label: string): Promise<string> {
  try {
    return await readArtifactRegularFile(path, "utf8");
  } catch (error) {
    throw productionHostBootFault("publication-identity-mismatch", `${label} is unreadable`, error);
  }
}

/** Read a required env var or throw a clear (secret-free) error. */
function reqEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[name];
  if (v === undefined || v === "") throw new Error(`missing required env var ${name}`);
  return v;
}

type AnonymousPerimeterBootRefusal =
  | AnonymousPerimeterConfigRefusal
  | AnonymousPerimeterIdentityRefusal;

interface DeferredOperationInvocation {
  readonly invocation: OperationInvocationService;
  bind(invocation: OperationInvocationService): void;
}

/**
 * Put the real invocation service through production admission before boot acquires
 * resources, then bind its implementation to the constructed host's own
 * serving authority before listen makes the route reachable.
 */
function deferredOperationInvocation(): DeferredOperationInvocation {
  let target: OperationInvocationService | undefined;
  return {
    invocation: Object.freeze({
      owns(serverReferenceId: string, pinned: PinnedVersion): boolean {
        return target?.owns(serverReferenceId, pinned) ?? false;
      },
      invoke(
        ...args: Parameters<OperationInvocationService["invoke"]>
      ): Promise<OperationInvocationResponse> {
        if (target !== undefined) {
          return target.invoke(...args);
        }
        const fault = systemFault4724({ phase: "pre-accept" });
        return Promise.resolve({ ok: false, ...fault });
      },
      invokeRecorded(
        ...args: Parameters<OperationInvocationService["invokeRecorded"]>
      ): Promise<ReplayInvokeResultV1> {
        if (target !== undefined) return target.invokeRecorded(...args);
        return Promise.resolve({ refused: systemFault4724({ phase: "pre-accept" }).code });
      },
    }),
    bind(invocation) {
      target = invocation;
    },
  };
}

function reportQueryCompositionOutcome(outcome: string): void {
  console.log(`server-host query composition: ${outcome}`);
}

function bootDiagnosticError(
  refusal: AnonymousPerimeterBootRefusal,
): Error & AnonymousPerimeterBootRefusal {
  return Object.assign(new Error(refusal.message), refusal);
}

function previewAndAnonymousRefusal(): Error & {
  readonly code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN";
  readonly fault: "system";
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly phase: "route-separation";
      readonly reason: "preview-and-anonymous";
    };
  };
} {
  return Object.assign(new Error("preview and anonymous perimeter cannot be enabled together"), {
    code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
    fault: "system" as const,
    repair: {
      id: "report-system-fault" as const,
      params: {
        phase: "route-separation" as const,
        reason: "preview-and-anonymous" as const,
      },
    },
  });
}

function diagnosticToStderr(diagnostic: HostInternalDiagnostic): void {
  if ("reason" in diagnostic) {
    console.error(
      `${diagnostic.code}: ${diagnostic.message}; ` +
        `reason=${diagnostic.reason}; phase=${diagnostic.phase}; ` +
        `discriminator=${diagnostic.discriminator}`,
    );
    return;
  }
  console.error(`${diagnostic.code}: ${diagnostic.message}`);
}

/**
 * Parse an integer env var with the historical lenient posture (`Number.parseInt`):
 * partial digits (`10junk` → 10), negatives, etc. are accepted when parseInt yields
 * a finite number.
 */
function intEnv(name: string, fallback: number, env: NodeJS.ProcessEnv = process.env): number {
  const v = env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) throw new Error(`env var ${name} is not an integer`);
  return n;
}

/** Build {@link HostConfig} from the environment. `DATABASE_URL` (a libpq URL) is
 *  parsed for the pg connection descriptor; its password is never logged. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ProductionHostConfig {
  const dbUrl = new URL(reqEnv("DATABASE_URL", env));
  const pg = {
    host: dbUrl.hostname,
    port: dbUrl.port === "" ? 5432 : Number.parseInt(dbUrl.port, 10),
    user: decodeURIComponent(dbUrl.username),
    password: decodeURIComponent(dbUrl.password),
    database: dbUrl.pathname.replace(/^\//, ""),
  };
  const tenantId = reqEnv("TENANT_ID", env);
  const artifactProgramId = env.KARST_ARTIFACT_PROGRAM_ID;
  const artifactActivationId = env.KARST_ARTIFACT_ACTIVATION_ID;
  if ((artifactProgramId === undefined) !== (artifactActivationId === undefined)) {
    throw new Error(
      "KARST_ARTIFACT_PROGRAM_ID and KARST_ARTIFACT_ACTIVATION_ID must be supplied together",
    );
  }
  const artifactPins =
    artifactProgramId === undefined
      ? undefined
      : Object.freeze({
          programId: artifactProgramId,
          activationId: artifactActivationId!,
        });
  const anonymousPerimeterEnabled = env.ANONYMOUS_PERIMETER_ENABLED === "1";
  // PREVIEW_ENABLED serves artifact-carried static assets; it excludes the anonymous perimeter.
  const previewEnabled = env.PREVIEW_ENABLED === "1";
  if (previewEnabled && anonymousPerimeterEnabled) {
    throw previewAndAnonymousRefusal();
  }

  // ── blob storage ───────────────────────────────────────
  // Every quota key remains required when storage is enabled.
  const storageEnabled = flagEnabled(env[STORAGE_ENABLED]);
  const storageQuota = storageEnabled ? storageQuotaFromEnv(env) : undefined;
  // Parse sweeper cadence at config time (before boot/listen acquires
  // resources) so a malformed STORAGE_SWEEP_INTERVAL_MS refuses before startup.
  const storageSweepIntervalMs = storageEnabled ? storageSweepIntervalMsFromEnv(env) : undefined;

  // ── pinned serving knobs ──────────
  // PIN_POLICY_ENABLED gates the pin-policy selection mount.
  // The raw parser remains exact opt-in for direct embedders;
  // the disposable tenant-group profile explicitly supplies `1`. The
  // platform key the mount authenticates against is SERVER_HOST_AUTH_TOKEN,
  // required unconditionally above (reqEnv), so the mount can never be composed
  // unauthenticatable from env; ServerHost re-checks at construction for
  // direct embedders. LIVE_PIN_WIDTH: W, default 4 (current + draining headroom
  // + 2 policy slots); non-integer refused here, non-positive at the host ctor.
  const pinPolicyEnabled = env.PIN_POLICY_ENABLED === "1";
  const livePinWidth = intEnv("LIVE_PIN_WIDTH", 4, env);
  // Tests that wait out one live-refresh poll cycle shorten it; unset keeps the host's 1,000 ms.
  const queryRefreshPollRaw = env.KARST_QUERY_REFRESH_POLL_MS;
  const queryRefreshPollIntervalMs =
    queryRefreshPollRaw === undefined || queryRefreshPollRaw === ""
      ? undefined
      : parseStrictNonNegIntEnv("KARST_QUERY_REFRESH_POLL_MS", queryRefreshPollRaw);
  if (queryRefreshPollIntervalMs === 0)
    throw new Error("env var KARST_QUERY_REFRESH_POLL_MS is not a positive integer");
  const port = intEnv("SERVER_HOST_PORT", 8080, env);
  const authToken = reqEnv("SERVER_HOST_AUTH_TOKEN", env);
  const budgets = {
    allocPerRequest: intEnv("ALLOC_PER_REQUEST", 4_000_000, env),
    residueDeadlineMs: intEnv("RESIDUE_DEADLINE_MS", 5_000, env),
  };
  // Storage signs its grants from the durable signing-key store.
  const storageSecret = storageEnabled ? reqEnv("AUTH_SECRET", env) : undefined;
  const storageSigningPool = storageSecret === undefined ? undefined : new Pool({ ...pg, max: 2 });
  const storageSigning =
    storageSigningPool === undefined
      ? undefined
      : {
          store: new PgSigningKeyStore(storageSigningPool),
          secret: storageSecret!,
        };
  // When storage is enabled, the boot seam supplies clock + jti entropy so
  // the host never falls back to ambient Date.now / randomUUID in the lane.
  const storageClock = storageEnabled
    ? {
        nowSource: (): number => Date.now(),
        storageNewJti: (): string => globalThis.crypto.randomUUID(),
      }
    : {};

  // ── exact local anonymous perimeter ─────────────────────
  // The browser-facing advertised URL and the process bind assertion are
  // intentionally separate inputs. Origin is derived from the advertised URL;
  // malformed URL input still reaches the validator and is attributed to the
  // advertisedBaseUrl field rather than escaping through URL construction.
  let anonymousProfile: NonNullable<HostConfig["anonymousPerimeter"]> | undefined;
  if (anonymousPerimeterEnabled) {
    const advertisedBaseUrl = env.ANONYMOUS_ADVERTISED_BASE_URL;
    let origin = advertisedBaseUrl;
    try {
      origin = advertisedBaseUrl === undefined ? undefined : new URL(advertisedBaseUrl).origin;
    } catch {
      // The total validator below owns the refusal and exact field token.
    }
    const checked = validateAnonymousPerimeterConfig(
      {
        localAppId: env.ANONYMOUS_LOCAL_APP_ID,
        advertisedBaseUrl,
        bindAddress: env.ANONYMOUS_BIND_ADDRESS,
        origin,
        cors: "none",
        zeroVehicle: "none",
      },
      { tenantId },
    );
    if ("refusal" in checked) {
      throw bootDiagnosticError(checked.refusal);
    }
    anonymousProfile = checked.ok;
  }

  let anonymous:
    | {
        readonly profile: NonNullable<HostConfig["anonymousPerimeter"]>;
        readonly pool: Pool;
        readonly sink: NonNullable<HostConfig["anonymousPerimeterRecordSink"]>;
      }
    | undefined;
  if (anonymousProfile !== undefined) {
    const pool = new Pool({ ...pg, max: 2 });
    const store = new PgAnonymousPerimeterRecordStore(pool);
    anonymous = {
      profile: anonymousProfile,
      pool,
      sink: store.sink(),
    };
  }

  const config: EnvHostConfig = {
    tenantId,
    artifactRoot: env.ARTIFACT_ROOT ?? "/var/lib/karst/artifacts",
    port,
    pg,
    authToken,
    ...(artifactPins === undefined ? {} : { artifactPins }),
    ...(storageSigning === undefined ? {} : { storageSigning, authPool: storageSigningPool }),
    ...(anonymous !== undefined
      ? {
          anonymousPerimeter: anonymous.profile,
          anonymousPerimeterRecordSink: anonymous.sink,
          anonymousPerimeterDiagnosticSink: diagnosticToStderr,
          anonymousPerimeterPool: anonymous.pool,
        }
      : {}),
    // Interlock: the admission verdict was ACCEPTED [HUMAN]
    // 2026-07-06 and the shell was enabled by the operator the same day, so the
    // deployment default is ON. RPC_SHELL_ENABLED=0 is the explicit kill-switch
    // (reverts to the pre-wiring posture: interpreted handler → 501) —
    // admission holds only while `rpc-shell` stays green, so the switch stays wired.
    rpcShellEnabled: env.RPC_SHELL_ENABLED !== "0",
    previewEnabled,
    pinPolicyEnabled,
    livePinWidth,
    storageEnabled,
    ...(storageQuota !== undefined ? { storageQuota } : {}),
    ...(storageSweepIntervalMs !== undefined ? { storageSweepIntervalMs } : {}),
    ...(queryRefreshPollIntervalMs === undefined ? {} : { queryRefreshPollIntervalMs }),
    ...storageClock,
    budgets,
  };
  return config;
}

/** Process entry authenticates the boot record inside the ACTIVE immutable version. */
export async function configFromProductionHostBootEnvelopeEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProductionHostConfig> {
  const cfg = configFromEnv(env);
  try {
    let active;
    try {
      active = await new FsArtifactStore(cfg.artifactRoot).getActive(cfg.tenantId);
    } catch (error) {
      throw productionHostBootFault(
        "boot-record-unreadable",
        "ACTIVE is not an exact readable pointer",
        error,
      );
    }
    if (active === null) return cfg;
    const path = join(cfg.artifactRoot, cfg.tenantId, active, "BOOT.json");
    let raw: string;
    try {
      raw = await readExactRegularFile(path, "active version boot record");
    } catch (error) {
      const directCode =
        typeof error === "object" && error !== null && "code" in error
          ? String((error as { readonly code?: unknown }).code)
          : undefined;
      const cause =
        typeof error === "object" && error !== null && "cause" in error
          ? (error as { readonly cause?: unknown }).cause
          : undefined;
      const causeCode =
        typeof cause === "object" && cause !== null && "code" in cause
          ? String((cause as { readonly code?: unknown }).code)
          : undefined;
      const code = causeCode ?? directCode;
      throw productionHostBootFault(
        code === "ENOENT" ? "boot-record-missing" : "boot-record-unreadable",
        code === "ENOENT"
          ? "active version boot record is missing"
          : "active version boot record is unreadable",
        error,
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch (error) {
      throw productionHostBootFault(
        "boot-record-malformed",
        "active version boot record is malformed JSON",
        error,
      );
    }
    const projectShapeActivationProof = verifyProductionHostBootEnvelope(
      value,
      reqEnv("SERVER_HOST_ACTIVATION_PUBLIC_KEY", env),
    );
    return Object.freeze({
      ...cfg,
      projectShapeActivationProof,
    });
  } catch (error) {
    await (cfg as EnvHostConfig).authPool?.end().catch(() => {});
    await (cfg as EnvHostConfig).anonymousPerimeterPool?.end().catch(() => {});
    throw error;
  }
}

/**
 * Transition mechanics for a production boot. Must not carry a selector;
 * The verified boot proof is the sole selector source.
 */
export interface ProductionHostShapeTransition {
  readonly transition: ShapeActivationTransition;
}

/**
 * Production process-entry config. Selector-bearing shape lifecycle fields are
 * owned here, not by {@link HostConfig}: serving construction stays selector-free
 * while `main` injects the publisher-supplied accepted activation input before
 * listen. ACTIVE, READY, catalog, env, and module bytes are not sources.
 */
export interface ProductionHostConfig extends HostConfig {
  /** Image the project-service child just published and matched to signed boot. */
  readonly justPublishedImage?: Awaited<ReturnType<FsArtifactStore["getImage"]>>;
  /**
   * The just-published image's server successor message, already bound to the signed
   * activation by its reader. Present only with `justPublishedImage`.
   */
  readonly justPublishedServerSuccessor?: Uint8Array;
  /**
   * Admitted physical shape transition owned by this process boot. Consumes
   * The verified boot input cannot carry a second selector.
   */
  readonly projectShapeActivation?: ProductionHostShapeTransition;
  /** Supervised lifecycle observation at the version-activation insert boundary. */
  readonly projectShapeActivationWriteCheckpoint?: VersionActivationWriteCheckpoint;
  /** Accepted active declarations used to emit a successor transition. */
  readonly projectShapePriorEntities?: readonly EntityStatement[];
  /**
   * Verifier-owned result of authenticating the publisher's sealed boot record.
   * Structural selector objects are not an admitted main() input.
   */
  readonly projectShapeActivationProof?: VerifiedProductionHostBootProof;
  /**
   * Narrow project-service source-only boot. It still runs the real ServerHost
   * and exact artifact admission, but has no application database to mutate.
   */
  readonly projectServiceSourceOnly?: true;
  /** Local composition may provide the host-owned port the operation journal writes through. */
  readonly operationJournalDatabase?: DatabasePort;
}

/** {@link ProductionHostConfig} plus process-lifetime pool handles the env path owns.
 *  Storage signing and anonymous-perimeter composition each create a dedicated
 *  pool; main()'s shutdown reclaims them through these handles. A supervised
 *  embedder that passes its own seams manages their pool lifetimes and never
 *  sets these private fields.
 *  `storageSweepIntervalMs` is parsed in {@link configFromEnv} so a bad value
 *  refuses before boot/listen — not on HostConfig (host.ts is fenced). */
interface EnvHostConfig extends ProductionHostConfig {
  authPool?: Pool;
  anonymousPerimeterPool?: Pool;
  storageSweepIntervalMs?: number;
}

/** The minimal pg surface the boot-DDL step needs (a `pg.Pool` satisfies it). */
interface BootDdlPool {
  query(sql: string): Promise<unknown>;
}

/** Namespace-only prerequisite for package-owned control-plane riders. */
export const KARST_NAMESPACE_DDL = `create schema if not exists "${KARST_SCHEMA_NAME}"`;

/** Apply only package-owned boot riders. Project/shape bootstrap is lifecycle-owned. */
export async function applyBootDdl(pool: BootDdlPool): Promise<void> {
  await pool.query(KARST_NAMESPACE_DDL);
  // Storage signs from `karst.jwks`.
  await pool.query(SIGNING_KEY_DDL);
  // Blob storage: karst.storage_* tables + delete-guard triggers.
  // References the karst schema; idempotent create-if-not-exists.
  await pool.query(STORAGE_DDL);
  // Durable invocation journal: karst.invocation_journal
  // + karst.invocation_attempts. It needs the karst
  // schema — and a SEPARATE constant because its at-most-one-open-attempt
  // guarantee is a partial unique index
  // (packages/app-host/test/write-stage.test.ts:393).
  await pool.query(INVOCATION_JOURNAL_DDL);
}

/**
 * Full-string non-negative integer grammar for storage env numbers.
 * Rejects partial parses (`500junk`), floats (`1.5`), scientific notation,
 * negatives, and values beyond Number.MAX_SAFE_INTEGER (for the Number path).
 * Allow up to 16 digits (covers MAX_SAFE_INTEGER = 9007199254740991); rely on
 * Number.isSafeInteger for the final bound — a 15-digit pre-cap wrongly refused
 * valid safe values like 1000000000000000.
 */
function parseStrictNonNegIntEnv(name: string, raw: string): number {
  // 16 digits covers Number.MAX_SAFE_INTEGER; longer strings are refused before Number().
  if (!/^\d+$/.test(raw) || raw.length > 16) {
    throw new Error(`env var ${name} is not a non-negative integer`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`env var ${name} is not a non-negative integer`);
  }
  return n;
}

/**
 * Full-string non-negative BigInt (quota byte counts may exceed MAX_SAFE_INTEGER).
 * Rejects signs, floats, and non-digit garbage.
 */
function parseStrictNonNegBigEnv(name: string, raw: string): bigint {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`env var ${name} is not a non-negative integer`);
  }
  try {
    return BigInt(raw);
  } catch {
    throw new Error(`env var ${name} is not a non-negative integer`);
  }
}

/**
 * Parse storage quota env keys. Every key is REQUIRED when STORAGE_ENABLED=1
 * (no baked defaults). Throws a secret-free error naming the missing variable.
 */
function storageQuotaFromEnv(env: NodeJS.ProcessEnv): StorageQuotaConfig {
  const reqBig = (name: string): bigint => {
    const v = env[name];
    if (v === undefined || v === "") {
      throw new Error(`STORAGE_ENABLED=1 requires env var ${name} (no baked quota defaults)`);
    }
    return parseStrictNonNegBigEnv(name, v);
  };
  const reqInt = (name: string): number => {
    const v = env[name];
    if (v === undefined || v === "") {
      throw new Error(`STORAGE_ENABLED=1 requires env var ${name} (no baked quota defaults)`);
    }
    return parseStrictNonNegIntEnv(name, v);
  };
  const reqFraction = (name: string): number => {
    const v = env[name];
    if (v === undefined || v === "") {
      throw new Error(`STORAGE_ENABLED=1 requires env var ${name} (no baked quota defaults)`);
    }
    // Fraction is a (0,1] real — full-string finite decimal only (no junk suffix).
    if (!/^(?:0\.\d+|[1-9]\d*(?:\.\d+)?|0)$/.test(v)) {
      throw new Error(`env var ${name} must be a number in (0, 1]`);
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n > 1) {
      throw new Error(`env var ${name} must be a number in (0, 1]`);
    }
    return n;
  };

  const maxBytes = reqBig("STORAGE_MAX_BYTES");
  const maxObjects = reqBig("STORAGE_MAX_OBJECTS");
  const maxFileBytes = reqInt("STORAGE_MAX_FILE_BYTES");
  const pendingTtlMs = reqInt("STORAGE_PENDING_TTL_MS");
  const orphanGraceMs = reqInt("STORAGE_ORPHAN_GRACE_MS");
  const pendingFraction = reqFraction("STORAGE_PENDING_FRACTION");
  // Grant TTL is operator-tunable but not a HUMAN quota ruling — default 15 min when unset.
  // Same strict integer grammar when set.
  const grantTtlRaw = env.STORAGE_GRANT_TTL_MS;
  const grantTtlMs =
    grantTtlRaw === undefined || grantTtlRaw === ""
      ? 900_000
      : (() => {
          const n = parseStrictNonNegIntEnv("STORAGE_GRANT_TTL_MS", grantTtlRaw);
          if (n <= 0) {
            throw new Error(`env var STORAGE_GRANT_TTL_MS must be a positive integer`);
          }
          return n;
        })();

  if (maxBytes <= 0n) throw new Error(`env var STORAGE_MAX_BYTES must be positive`);
  if (maxObjects <= 0n) throw new Error(`env var STORAGE_MAX_OBJECTS must be positive`);
  if (maxFileBytes <= 0) throw new Error(`env var STORAGE_MAX_FILE_BYTES must be positive`);
  if (pendingTtlMs <= 0) throw new Error(`env var STORAGE_PENDING_TTL_MS must be positive`);
  if (orphanGraceMs <= 0) throw new Error(`env var STORAGE_ORPHAN_GRACE_MS must be positive`);

  return {
    maxBytes,
    maxObjects,
    maxFileBytes,
    pendingTtlMs,
    orphanGraceMs,
    pendingFraction,
    grantTtlMs,
  };
}

/**
 * Ops cadence for the lifecycle sweeper. Optional — default 60s when storage
 * is enabled (not a security/quota value). `0` disables the interval.
 * Strict full-string safe-int when set.
 */
function storageSweepIntervalMsFromEnv(env: NodeJS.ProcessEnv): number {
  const raw = env.STORAGE_SWEEP_INTERVAL_MS;
  if (raw === undefined || raw === "") return 60_000;
  return parseStrictNonNegIntEnv("STORAGE_SWEEP_INTERVAL_MS", raw);
}

/** Mint-if-absent signing key (idempotent across boots). When `latestKey(allJwks(), nowMs)`
 *  is `null` — no live key — mint one fresh EdDSA row (`expiresAt: null`) and insert it;
 *  otherwise leave the store untouched. Returns whether it minted (log-friendly, secret-free).
 *  `latestKey` filters dead keys, so a store holding only an EXPIRED key re-mints. */
export async function ensureSigningKey(
  store: SigningKeyStore,
  secret: string,
  nowMs: number,
): Promise<boolean> {
  const rows = await store.allJwks();
  if (latestKey(rows, nowMs) !== null) return false;
  await store.insertJwk(await generateKeyRow("EdDSA", secret, nowMs, null));
  return true;
}

/** A started host plus its shutdown closure (stop lifecycle loops, close the host, end
 *  composition-owned pools). Returned so a supervised embedder — and the process-entry
 *  branch — can tear the host down cleanly. */
/**
 * The application database a host started without one attaches (`StartedHost.attachDatabase`):
 * opened, with its storage configuration built, before the attach changes anything.
 */
export type ProductionHostDatabaseAttachment = Readonly<{
  applicationDatabasePort: DatabasePort;
  operationJournalDatabase: DatabasePort;
  storageDatabase: NonNullable<HostConfig["storageDatabase"]>;
  storageReadClient: NonNullable<HostConfig["storageReadClient"]>;
  anonymousPerimeter: NonNullable<HostConfig["anonymousPerimeter"]>;
  storage: Pick<
    HostConfig,
    "storageEnabled" | "storageQuota" | "storageSigning" | "storageNewJti" | "nowSource"
  >;
  databaseEngine?: "sqlite";
}>;

export interface StartedHost {
  readonly host: ServerHost;
  /**
   * Attach the application database to a project-service host started without one, once, in one
   * synchronous step (`ServerHost.attachDatabase`): its port and shape guard, storage, anonymous
   * perimeter and operation invocation over the attached journal. Throws, changing nothing, on a
   * host that has a database or an invalid attachment.
   */
  attachDatabase(attachment: ProductionHostDatabaseAttachment): void;
  readonly activationReadiness?: Readonly<{
    readonly revision: 4;
    readonly tenantId: string;
    readonly versionId: string;
    readonly processId: number;
    readonly processStart: string;
    readonly containerId: string;
    readonly token: string;
    readonly generation: number;
    readonly releaseImageId: string;
    readonly activationDigest: `b3:${string}`;
  }>;
  shutdown(): Promise<void>;
}

async function writeActivationReadiness(
  path: string,
  value: StartedHost["activationReadiness"],
): Promise<void> {
  if (value === undefined) return;
  const directory = await openArtifactDirectory(dirname(path));
  try {
    const target = nodeOwnedDirectory.pathWithin(directory, basename(path));
    const candidate = `${target}.tmp-${process.pid}-${globalThis.crypto.randomUUID()}`;
    const file = await open(
      candidate,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(`${JSON.stringify(value)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(candidate, target);
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/**
 * Admit a resolved host configuration at the production composition root.
 *
 * `HostConfig` remains permissive for direct host construction, but production
 * must never mount the native invocation service without the validated anonymous
 * perimeter that owns its request authority. A caller-supplied refresh
 * attachment is also refused: production owns the image-bound snapshot producer.
 */
export function admitProductionHostConfig<C extends HostConfig>(cfg: C): C {
  if (cfg.operationInvocation != null && cfg.anonymousPerimeter == null) {
    throw Object.assign(new Error("operation invocation requires an anonymous perimeter profile"), {
      code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: {
          phase: "route-separation" as const,
          reason: "ingress-without-profile" as const,
        },
      },
    });
  }
  if (cfg.queryRefresh != null) {
    const reason =
      cfg.anonymousPerimeter == null
        ? "query-refresh-without-profile"
        : "query-refresh-preconfigured";
    throw Object.assign(
      new Error(
        reason === "query-refresh-without-profile"
          ? "query refresh requires an anonymous perimeter profile"
          : "production query refresh must be composed by the host",
      ),
      {
        code: "KST_ANONYMOUS_PERIMETER_INVARIANT_BROKEN" as const,
        fault: "system" as const,
        repair: {
          id: "report-system-fault" as const,
          params: {
            phase: "route-separation" as const,
            reason,
          },
        },
      },
    );
  }
  return cfg;
}

function productionOperationInvocation(
  host: ServerHost,
  cfg: HostConfig,
  database: DatabasePort,
  reportHandlerFailure: (failure: HandlerFailureReport) => void,
): OperationInvocationService {
  const serving = host.operationServingAuthority();
  const runtime: ServerOperationRuntime = createServerOperationRuntime({
    tenantId: cfg.tenantId,
    serving,
    sessionStore: {
      currentSession: () => host.anonymousSessionIncarnation(),
    },
    // Anonymous invocation always supplies the artifact-verified request authority
    // to invoke(request, authority). The wider factory's legacy ambient path stays
    // fail-closed and is not exposed through the narrow runtime binding above.
    invocationStore: {
      currentHandle: () => undefined,
    },
    journal: createInvocationJournalPg({
      database,
      reportSystemFault(fault) {
        console.error(`operation journal ${fault.code}: ${fault.message}`);
      },
    }),
    budgets: cfg.budgets,
    mintInvocationId: () => mintInvocationId(`inv:${globalThis.crypto.randomUUID()}`),
    nowSource: Date.now,
    reportHandlerFailure,
    querySnapshotAttemptFor: (releaseImageId) => querySnapshotAttemptForHost(host, releaseImageId),
    querySnapshotFaultFor: (releaseImageId) => querySnapshotFaultForHost(host, releaseImageId),
  });
  return createOperationInvocationService({ serving, runtime });
}

/** Host facts the production process entry reads about itself. Node defaults read `/proc`. */
export interface ProductionHostPlatform {
  /** The boot incarnation is this process's stat-only start time. */
  readonly processIdentity: Pick<ProcessIdentity, "startTime"> &
    Partial<Pick<ProcessIdentity, "self">>;
  /** Where a server function's uncoded failure goes; a standalone host writes it to stderr. */
  readonly reportHandlerFailure: (failure: HandlerFailureReport) => void;
}

/** Apply the boot DDL idempotently and start the host on the last-active version (if any).
 *  Exported for a supervised embedding;
 *  also run on module load. Signal handling lives in the process-entry branch, not here. */
export async function main(
  cfg?: ProductionHostConfig,
  platform: Partial<ProductionHostPlatform> = {},
): Promise<StartedHost> {
  const processIdentity = platform.processIdentity ?? nodeProcessIdentity;
  let processId: number | undefined;
  let processStart: string | null;
  try {
    processId =
      processIdentity.self === undefined ? process.pid : processIdentity.self()?.processId;
    if (processId === undefined) {
      throw new TypeError("host process identity is unavailable");
    }
    processStart = await processIdentity.startTime(processId);
  } catch (error) {
    throw productionHostBootFault(
      "boot-record-unreadable",
      "host process incarnation is unavailable",
      error,
    );
  }
  if (processStart === null) {
    throw productionHostBootFault(
      "boot-record-unreadable",
      "host process incarnation is unavailable",
    );
  }
  cfg ??= await configFromProductionHostBootEnvelopeEnv(process.env);
  let deferredInvocation: DeferredOperationInvocation | undefined;
  if (cfg.anonymousPerimeter != null && cfg.operationInvocation == null) {
    deferredInvocation = deferredOperationInvocation();
    cfg = { ...cfg, operationInvocation: deferredInvocation.invocation };
  }
  cfg = admitProductionHostConfig(cfg);
  refuseParallelProductionActivationSelector(cfg.projectShapeActivation);
  const browserProfile = readValidatedBrowserRuntimeProfile();
  const authPool = (cfg as EnvHostConfig).authPool;
  const anonymousPerimeterPool = (cfg as EnvHostConfig).anonymousPerimeterPool;

  // Resolve/validate sweep cadence immediately after config and BEFORE any
  // pool or host.listen() — customCfg may omit storageSweepIntervalMs and fall
  // through to env; a malformed value must refuse before resources are live.
  const resolvedSweepIntervalMs =
    cfg.storageEnabled === true
      ? ((cfg as EnvHostConfig).storageSweepIntervalMs ??
        storageSweepIntervalMsFromEnv(process.env))
      : undefined;
  if (
    resolvedSweepIntervalMs !== undefined &&
    (!Number.isSafeInteger(resolvedSweepIntervalMs) || resolvedSweepIntervalMs < 0)
  ) {
    throw new Error(`storageSweepIntervalMs must be a non-negative safe integer`);
  }

  const store = new FsArtifactStore(cfg.artifactRoot, {
    durable: cfg.processScopedArtifactRoot !== true,
  });
  const applicationDatabasePool =
    cfg.projectServiceSourceOnly === true
      ? undefined
      : cfg.applicationDatabasePort === undefined
        ? new Pool({ ...cfg.pg, max: 8 })
        : undefined;
  const applicationDatabasePort =
    cfg.applicationDatabasePort ??
    (applicationDatabasePool === undefined
      ? undefined
      : createPgDatabasePort(applicationDatabasePool, {
          contextMode: browserProfile === undefined ? "node-async-local" : "explicit-browser",
        }));
  let active: string | null;
  let activeArtifact: Awaited<ReturnType<FsArtifactStore["getImage"]>> | undefined;
  let projectShapeActivationInput: ActivationInput | undefined;
  let projectShapeBoot:
    | Readonly<{
        readonly activationInput: ActivationInput;
        readonly activationDigest: `b3:${string}`;
        readonly launch: ProductionHostBootIdentityV1;
        readonly publication: Readonly<{
          readonly publicationRef: string;
          readonly publicationDigest: string;
          readonly artifactDigest?: `b3:${string}`;
          readonly releaseImageId: string;
          readonly serverSuccessorDigest?: `b3:${string}`;
        }>;
      }>
    | undefined;
  /** The version-local server successor of a staged image, bound to the signed digest. */
  let stagedServerSuccessor: Uint8Array | undefined;
  try {
    try {
      active = await store.getActive(cfg.tenantId);
    } catch (error) {
      throw productionHostBootFault(
        "boot-record-unreadable",
        "ACTIVE is not an exact readable pointer",
        error,
      );
    }
    if (active === null && cfg.justPublishedImage !== undefined) {
      throw productionHostBootFault(
        "release-image-mismatch",
        "prepared image has no active version",
      );
    }
    if (active !== null) {
      try {
        activeArtifact = cfg.justPublishedImage ?? (await store.getImage(cfg.tenantId, active));
        if (
          activeArtifact.artifact.tenantId !== cfg.tenantId ||
          activeArtifact.artifact.v !== active
        ) {
          throw new Error("prepared image belongs to a different active version");
        }
      } catch (error) {
        throw productionHostBootFault(
          "release-image-mismatch",
          "active image is not an exact readable publication",
          error,
        );
      }
      projectShapeBoot = productionHostBootFromProof(cfg.projectShapeActivationProof);
      projectShapeActivationInput = projectShapeBoot.activationInput;
      const publicationPath = join(cfg.artifactRoot, cfg.tenantId, active, "publication.json");
      let publicationValue: unknown;
      try {
        publicationValue = JSON.parse(
          await readExactRegularFile(publicationPath, "version-local publication identity"),
        ) as unknown;
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "KST_SERVER_ACTIVATION_HANDOFF_REFUSED"
        )
          throw error;
        throw productionHostBootFault(
          "publication-identity-mismatch",
          "version-local publication identity is malformed",
          error,
        );
      }
      const publication = ownProductionHostPublicationRecord(publicationValue);
      const expectedPublication = projectShapeBoot.publication;
      if (
        publication.versionId !== active ||
        publication.publicationRef !== expectedPublication.publicationRef ||
        publication.publicationDigest !== expectedPublication.publicationDigest ||
        publication.artifactDigest !== expectedPublication.artifactDigest ||
        publication.releaseImageId !== expectedPublication.releaseImageId ||
        publication.serverSuccessorDigest !== expectedPublication.serverSuccessorDigest
      ) {
        throw productionHostBootFault(
          "publication-identity-mismatch",
          "version-local publication identity differs from authenticated boot",
        );
      }
      // A staged image that names a server NF record carries its full successor message
      // beside publication.json (tenant deploy). Read and bound once to the signed
      // digest; a missing or different file refuses the boot.
      if (
        cfg.justPublishedImage === undefined &&
        expectedPublication.serverSuccessorDigest !== undefined
      ) {
        let bytes: Uint8Array | undefined;
        try {
          bytes = await readArtifactRegularFile(
            join(cfg.artifactRoot, cfg.tenantId, active, SERVER_SUCCESSOR_FILE),
          );
        } catch (error) {
          if (
            typeof error !== "object" ||
            error === null ||
            (error as { readonly code?: unknown }).code !== "ENOENT"
          )
            throw error;
        }
        verifyServerSuccessorDigest(expectedPublication, bytes);
        stagedServerSuccessor = bytes;
      }
      if (activeArtifact.releaseImageId !== expectedPublication.releaseImageId) {
        throw productionHostBootFault(
          "release-image-mismatch",
          "served ReleaseImage differs from authenticated publication identity",
        );
      }
      requireProductionActivationInputForArtifact(
        cfg.tenantId,
        active,
        projectShapeActivationInput,
        activeArtifact.artifact.entities ?? [],
      );
      // The child just published the approved bytes, or this process read and
      // verified them. Recheck the small selection pointer at the database
      // boundary without reading and hashing the whole image again. This does
      // not exclude arbitrary same-UID file mutation outside the store writer.
      try {
        const selected = await readArtifactRegularFile(
          join(cfg.artifactRoot, cfg.tenantId, active, IMAGE_POINTER_KEY),
          "utf8",
        );
        if (selected !== activeArtifact.releaseImageId) {
          throw new Error("image selection changed");
        }
      } catch (error) {
        throw productionHostBootFault(
          "release-image-mismatch",
          "durable image selection differs from the prepared boot image",
          error,
        );
      }
      if (applicationDatabasePort !== undefined) {
        await preflightProductionProjectShapeActivation({
          port: applicationDatabasePort,
          tenantId: cfg.tenantId,
          activeVersion: active,
          entities: activeArtifact.artifact.entities ?? [],
          activationInput: projectShapeActivationInput,
        });
      }
    }
    if (cfg.projectServiceSourceOnly === true) {
      if (
        active === null ||
        (activeArtifact?.artifact.entities?.length ?? 0) !== 0 ||
        cfg.storageEnabled === true ||
        cfg.anonymousPerimeter !== undefined ||
        cfg.applicationDatabasePort !== undefined
      ) {
        throw new TypeError("project-service source-only host configuration is invalid");
      }
    } else if (applicationDatabasePool === undefined && cfg.applicationDatabasePort !== undefined) {
      // Injected local PGlite vehicle: shape lifecycle owns karst metadata.
    } else {
      const bootPool = new Pool({ ...cfg.pg, max: 1 });
      try {
        await applyBootDdl(bootPool);
        if (cfg.anonymousPerimeter !== undefined && anonymousPerimeterPool !== undefined) {
          await applyAnonymousPerimeterDdl(bootPool);
        }
      } finally {
        await bootPool.end();
      }
    }
  } catch (error) {
    if (anonymousPerimeterPool !== undefined) {
      await anonymousPerimeterPool.end().catch(() => {});
    }
    if (authPool !== undefined) await authPool.end().catch(() => {});
    if (applicationDatabasePool !== undefined) {
      await applicationDatabasePool.end().catch(() => {});
    }
    throw error;
  }

  if (cfg.anonymousPerimeter == null) {
    reportQueryCompositionOutcome("not installed: profile-absent");
  } else if (active === null) {
    reportQueryCompositionOutcome("not installed: no-active-version");
  } else {
    reportQueryCompositionOutcome(
      "refresh-only /_server/query-refresh mounted; binding lifecycle pending",
    );
  }

  // One injected pool serves both HTTP storage mutations and lifecycle work;
  // each coordinator call checks out one physical connection and owns its txn.
  const storagePool =
    cfg.storageEnabled === true && cfg.storageDatabase === undefined
      ? new Pool({ ...cfg.pg, max: 8 })
      : undefined;
  const storageDatabase =
    cfg.storageDatabase ??
    (storagePool === undefined
      ? undefined
      : createPgDatabasePort(storagePool, {
          contextMode: browserProfile === undefined ? "node-async-local" : "explicit-browser",
          hostWritten: true,
        }));
  // The durable operation journal holds one connection per transaction. It is
  // process-lifetime and exists only for the production-composed anonymous
  // invocation service.
  const operationPool =
    deferredInvocation === undefined || cfg.operationJournalDatabase !== undefined
      ? undefined
      : new Pool({ ...cfg.pg, max: 8 });
  // One process-shared direct-Postgres vehicle for all image-bound application
  // writers. Tests and supervised embedders may inject an equivalent port.
  // Shape activation below runs before serving whenever this process owns the
  // application database, so served images guard their writes against it.
  const shapeGuard =
    applicationDatabasePort !== undefined && cfg.projectServiceSourceOnly !== true
      ? { imageShapeGuard: true as const }
      : {};
  const storageHostCfg: HostConfig =
    storageDatabase === undefined
      ? {
          ...cfg,
          ...(applicationDatabasePort === undefined ? {} : { applicationDatabasePort }),
          ...shapeGuard,
        }
      : {
          ...cfg,
          ...(applicationDatabasePort === undefined ? {} : { applicationDatabasePort }),
          ...shapeGuard,
          storageDatabase,
        };
  const reportHandlerFailure =
    platform.reportHandlerFailure ??
    ((failure: HandlerFailureReport) => {
      console.error(
        escapeHandlerFailureText(
          `${failure.entry} failed: ${failure.text}${
            failure.invocationId === undefined ? "" : ` (${failure.invocationId})`
          }`,
        ),
      );
    });
  let hostCfg: HostConfig;
  let host: ServerHost;
  // The image's esbuild-wasm initializes on the first build, not at boot: no boot step builds.
  // Concurrent first builds share one acquire; a failed acquire fails its builds and is retried.
  type BrowserBundler = Promise<
    Readonly<{ bundlerProvider: ModuleBundlerProvider; close(): void }>
  >;
  let browserBundler: BrowserBundler | undefined;
  const closeBrowserBundler = async (): Promise<void> => {
    const acquiring = browserBundler;
    if (acquiring === undefined) return;
    browserBundler = undefined;
    (await acquiring.catch(() => undefined))?.close();
  };
  try {
    // The host bundles server modules; CSS transformation and class scanning are not done here.
    let bundlerProvider: ModuleBundlerProvider | undefined;
    if (browserProfile !== undefined) {
      const providers = await import("@karst/browser-runtime/providers");
      // A wrong esbuild pin still fails the boot.
      providers.checkBrowserBundlerPin(browserProfile);
      const acquire = () => {
        if (browserBundler !== undefined) return browserBundler;
        const acquiring: BrowserBundler = providers
          .createBrowserBundlerProvider(browserProfile)
          .catch((error: unknown) => {
            if (browserBundler === acquiring) browserBundler = undefined;
            throw error;
          });
        browserBundler = acquiring;
        return acquiring;
      };
      bundlerProvider = Object.freeze({
        build: (async (options: Parameters<ModuleBundlerProvider["build"]>[0]) =>
          (await acquire()).bundlerProvider.build(options)) as ModuleBundlerProvider["build"],
      });
    }
    hostCfg = {
      ...storageHostCfg,
      reportHandlerFailure,
      ...(bundlerProvider === undefined ? {} : { bundlerProvider }),
      // The executor's fixed runtime bundles ship prebuilt: the image's beside its boot config
      // (image.ts), a release's beside its Solid kernel. Only a checkout-source executor builds them.
      ...(() => {
        const prebuiltRuntimeRoot =
          browserProfile === undefined
            ? releaseModuleRuntimeRoot()
            : browserModuleRuntimeRoot(browserProfile);
        return prebuiltRuntimeRoot === undefined ? {} : { prebuiltRuntimeRoot };
      })(),
      contextMode: browserProfile === undefined ? "node-async-local" : "explicit-browser",
    };
    host = new ServerHost(hostCfg);
  } catch (error) {
    // No build can have run before the host exists, so no bundler was acquired.
    if (storagePool !== undefined) await storagePool.end().catch(() => {});
    if (operationPool !== undefined) await operationPool.end().catch(() => {});
    if (applicationDatabasePool !== undefined) {
      await applicationDatabasePool.end().catch(() => {});
    }
    if (authPool !== undefined) await authPool.end().catch(() => {});
    if (anonymousPerimeterPool !== undefined) {
      await anonymousPerimeterPool.end().catch(() => {});
    }
    throw error;
  }
  async function reclaimHost(error: unknown): Promise<never> {
    await host.close().catch(() => {});
    await closeBrowserBundler().catch(() => {
      /* Preserve the boot failure. */
    });
    if (storagePool !== undefined) await storagePool.end().catch(() => {});
    if (operationPool !== undefined) await operationPool.end().catch(() => {});
    if (applicationDatabasePool !== undefined) {
      await applicationDatabasePool.end().catch(() => {});
    }
    if (authPool !== undefined) await authPool.end().catch(() => {});
    if (anonymousPerimeterPool !== undefined) {
      await anonymousPerimeterPool.end().catch(() => {});
    }
    throw error;
  }

  // Set once this boot's shape activation commits: a later boot failure leaves the database on
  // this candidate's shape, which the parent must learn (`shapeActivated` on the failure row).
  let shapeActivated = false;
  try {
    if (deferredInvocation !== undefined) {
      deferredInvocation.bind(
        productionOperationInvocation(
          host,
          hostCfg,
          cfg.operationJournalDatabase ??
            createPgDatabasePort(operationPool!, {
              contextMode: browserProfile === undefined ? "node-async-local" : "explicit-browser",
              hostWritten: true,
            }),
          reportHandlerFailure,
        ),
      );
    }
    const activationInput = sourceProductionActivationInput({
      ...(projectShapeActivationInput === undefined
        ? {}
        : { activationInput: projectShapeActivationInput }),
    });
    if (active !== null) {
      const artifact = activeArtifact!.artifact;
      const projection = projectShapeOnce(artifact.entities ?? []);
      const serverSuccessor =
        activeArtifact === cfg.justPublishedImage
          ? cfg.justPublishedServerSuccessor
          : stagedServerSuccessor;
      // Admission reads no database state: a refused image leaves the shape uncommitted.
      const admitted =
        cfg.projectShapeActivationProof === undefined
          ? await host.admit(active, activeArtifact!, serverSuccessor)
          : await host.admitVerifiedRuntimeSuccessor(
              Object.freeze({
                proof: cfg.projectShapeActivationProof,
                preparedImage: activeArtifact!,
                ...(serverSuccessor === undefined ? {} : { serverSuccessor }),
              }),
            );
      // The shape commit and the server execution's preparation (a new Worker loads its modules)
      // run side by side, as for a live successor: the Worker reaches the database only through
      // requests, which it gets once published after the commit. A failed commit discards the
      // preparation before `reclaimHost` closes; a failed preparation refuses once the commit
      // settled.
      const shapeCommitted =
        cfg.projectServiceSourceOnly === true
          ? undefined
          : (async () => {
              shapeActivated =
                (await runProductionProjectShapeLifecycle({
                  port: applicationDatabasePort!,
                  projection,
                  tenantId: cfg.tenantId,
                  activeVersion: active,
                  readVersionEntities: async (version) => {
                    try {
                      const image = await store.getImage(cfg.tenantId, version);
                      return image.artifact.entities ?? [];
                    } catch (error) {
                      if (error instanceof ArtifactStoreError) return undefined;
                      throw error;
                    }
                  },
                  ...(cfg.projectShapePriorEntities === undefined
                    ? {}
                    : { priorEntities: cfg.projectShapePriorEntities }),
                  activationInput: activationInput!,
                  ...(cfg.projectShapeActivationWriteCheckpoint === undefined
                    ? {}
                    : { activationWriteCheckpoint: cfg.projectShapeActivationWriteCheckpoint }),
                  ...(cfg.projectShapeActivation === undefined
                    ? {}
                    : { activation: { transition: cfg.projectShapeActivation.transition } }),
                })) !== undefined;
            })();
      const activation = host.activateAdmitted(admitted, shapeCommitted);
      // Its refusal is read below, after the commit's.
      void activation.catch(() => undefined);
      try {
        await shapeCommitted;
      } catch (error) {
        await activation.catch(() => undefined);
        throw error;
      }
      await activation;
    }
    await host.listen();
    const signing = cfg.storageSigning;
    if (signing !== undefined) {
      // Mint-if-absent the signing key (idempotent across boots). Secret-free log line.
      const minted = await ensureSigningKey(signing.store, signing.secret, Date.now());
      console.log(`server-host auth: signing key ${minted ? "minted" : "present"}`);
    }
  } catch (error) {
    // Candidate/selector/canonical-shape validation and physical activation
    // complete before listen. A coded refusal must not leave a listener bound.
    await reclaimHost(shapeActivated ? shapeActivatedFailure(error) : error);
  }

  // ── blob-storage lifecycle sweeper ─────────────
  // Host machinery outside WAL/replay. Overlap-guarded interval. Only when STORAGE_ENABLED=1 and STORAGE_SWEEP_INTERVAL_MS > 0.
  // Quota TTL/grace ms already parsed on cfg.storageQuota; no ambient clock.
  // Sweep interval was resolved at the top of main() before resources.
  let storageSweeper: StorageSweeper | undefined;
  if (cfg.storageEnabled === true && cfg.storageQuota !== undefined) {
    const sweepTickMs = resolvedSweepIntervalMs ?? 0;
    if (sweepTickMs > 0) {
      // Same admitted provider the HTTP lane uses (cfg.storageProvider),
      // falling back to a PG-bytea provider on the shared storage pool.
      const sweepProvider: StorageProvider =
        cfg.storageProvider ??
        new PgByteaStorageProvider({ client: cfg.storageReadClient ?? storagePool! });
      storageSweeper = new StorageSweeper({
        coordinator: new StorageTransactionCoordinator(storageDatabase!),
        nowIso: () => new Date(Date.now()).toISOString(),
        pendingTtlMs: cfg.storageQuota.pendingTtlMs,
        orphanGraceMs: cfg.storageQuota.orphanGraceMs,
        tickMs: sweepTickMs,
        provider: sweepProvider,
        onDiagnostic: (d) => {
          // Fixed external messages only — no raw SQL / provider / paths.
          // Hash is a content-address key (not a filesystem path).
          const hashPart = d.hash !== undefined ? ` hash=${d.hash}` : "";
          console.error(`storage ${d.code}: ${d.message}${hashPart}`);
        },
      });
      storageSweeper.start();
    }
  }

  const shutdown = async (): Promise<void> => {
    if (storageSweeper !== undefined) await storageSweeper.stop();
    await host.close();
    if (storagePool !== undefined) await storagePool.end();
    if (operationPool !== undefined) await operationPool.end();
    if (applicationDatabasePool !== undefined) await applicationDatabasePool.end();
    // Reclaim the dedicated signing-store pool the env path opened; no-op when storage is off or an embedder owns the pool.
    if (authPool !== undefined) await authPool.end();
    if (anonymousPerimeterPool !== undefined) {
      await anonymousPerimeterPool.end();
    }
    await closeBrowserBundler();
  };

  const activationReadiness =
    active === null || projectShapeBoot === undefined
      ? undefined
      : Object.freeze({
          revision: 4 as const,
          tenantId: cfg.tenantId,
          versionId: active,
          processId,
          processStart,
          containerId: process.env.HOSTNAME ?? "local-process",
          token: projectShapeBoot.launch.token,
          generation: projectShapeBoot.launch.generation,
          releaseImageId: projectShapeBoot.publication.releaseImageId,
          activationDigest: projectShapeBoot.activationDigest,
        });
  // Boot-only wiring (shape lifecycle, the source-only checks) needs nothing at an attach:
  // the attached port is injected, so the shape lifecycle owns its metadata.
  const startedWithoutDatabase = cfg.projectServiceSourceOnly === true;
  const attachDatabase = (attachment: ProductionHostDatabaseAttachment): void => {
    if (!startedWithoutDatabase)
      throw new TypeError("only a project-service host started without a database attaches one");
    host.attachDatabase({
      applicationDatabasePort: attachment.applicationDatabasePort,
      imageShapeGuard: true,
      storageDatabase: attachment.storageDatabase,
      storageReadClient: attachment.storageReadClient,
      ...attachment.storage,
      anonymousPerimeter: attachment.anonymousPerimeter,
      anonymousPerimeterRecordSink: () => undefined,
      operationInvocation: productionOperationInvocation(
        host,
        hostCfg,
        attachment.operationJournalDatabase,
        reportHandlerFailure,
      ),
      ...(attachment.databaseEngine === undefined
        ? {}
        : { databaseEngine: attachment.databaseEngine }),
    });
  };
  return {
    host,
    ...(activationReadiness === undefined ? {} : { activationReadiness }),
    attachDatabase,
    shutdown,
  };
}

// Run when invoked as the process entry point (not when imported by a test). Signal
// handlers are installed ONLY here — never inside exported main() (tests import it).
if (
  import.meta.url === `file://${process.argv[1]}` &&
  process.argv[2] !== "--project-service-child"
) {
  main()
    .then(async (started) => {
      try {
        if (started.activationReadiness !== undefined) {
          const root = process.env.ARTIFACT_ROOT ?? "/var/lib/karst/artifacts";
          await writeActivationReadiness(
            join(root, started.activationReadiness.tenantId, "HOST_READY.json"),
            started.activationReadiness,
          );
        }
      } catch (error) {
        await started.shutdown().catch(() => {});
        throw productionHostBootFault(
          "boot-record-unreadable",
          "activation readiness could not be durably published",
          error,
        );
      }
      let closing = false;
      const onSignal = (): void => {
        if (closing) return;
        closing = true;
        started.shutdown().then(
          () => process.exit(0),
          (err) => {
            console.error(
              `server-host shutdown failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            process.exit(1);
          },
        );
      };
      process.on("SIGTERM", onSignal);
      process.on("SIGINT", onSignal);
    })
    .catch((err) => {
      // Fail loud; never log secrets (the error messages here carry none).
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        "fault" in err &&
        "repair" in err
      ) {
        console.error(
          JSON.stringify({
            code: err.code,
            fault: err.fault,
            message: err instanceof Error ? err.message : "server-host boot refused",
            repair: err.repair,
          }),
        );
      } else {
        console.error(
          `server-host failed to start: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      process.exitCode = 1;
    });
}
