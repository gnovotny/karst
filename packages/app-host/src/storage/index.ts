// App-host storage — ledger, provider, content addressing.

export {
  LIFECYCLE_GUC,
  LIFECYCLE_GUC_ALLOW,
  QUOTA_SINGLETON_ID,
  REF_DETACH_GUC,
  REF_DETACH_GUC_ALLOW,
  STORAGE_DDL,
} from "./ddl.js";

export {
  assertClientHashMatches,
  assertContentHash,
  contentHashOf,
  isContentHash,
  type ContentHash,
} from "./hash.js";

export type {
  GetResult,
  HeadResult,
  PutResult,
  StorageProvider,
  StorageMutationCapability,
  StorageStatements,
  StorageTxn,
} from "./provider.js";

export { SQLITE_STORAGE_DDL, SQLITE_STORAGE_STATEMENTS } from "./sqlite.js";

export {
  PgByteaStorageProvider,
  PgProviderQueries,
  PG_PROVIDER_SQL,
  type PgByteaStorageProviderOptions,
  type PgQueryClient,
} from "./provider-pg.js";

export {
  acquireHashLock,
  acquireHashLocksSorted,
  bumpQuota,
  burnJti,
  checkQuotaAllows,
  countRefs,
  decrementQuota,
  deleteRef,
  detachAndOrphanRemovedFieldRefs,
  detachRefsForRemovedField,
  insertPendingObject,
  insertRef,
  isOrphanPastGrace,
  isPendingPastTtl,
  LEDGER_SQL,
  ledgerHasObject,
  LedgerQueries,
  lifecycleDeletePlan,
  lockPendingPrincipalsSorted,
  orphanGraceCutoffIso,
  ORPHAN_GRACE_DAYS,
  PENDING_TTL_HOURS,
  pendingTtlCutoffIso,
  releasePendingBytes,
  selectObjectByHash,
  selectOrphansPastGrace,
  selectPendingForUpdate,
  selectPendingPastTtl,
  selectQuotaForUpdate,
  selectRefsByHash,
  selectRefsForRow,
  setLifecycleGuc,
  toBigInt,
  transitionAttachedToOrphaned,
  transitionOrphanedToAttached,
  transitionPendingToAttached,
  tryBumpPendingBytes,
  storageStatementReadClient,
  StorageTransactionCoordinator,
  StorageObjectMissingError,
  type StorageSavepointMutation,
  type InsertPendingObjectInput,
  type LifecycleDeleteObject,
  type ObjectState,
  type SqlQuery,
  type StorageObjectRow,
  type StoragePendingRow,
  type StorageQuotaSnapshot,
  type StorageRefRow,
} from "./ledger.js";

export {
  assertGrantAllowsSize,
  assertGrantAllowsType,
  GrantError,
  matchesAccept,
  mintGrant,
  mintGrantLatest,
  mintGrantWithRow,
  verifyGrant,
  type GrantClaims,
  type GrantErrorReason,
  type GrantKeyLookup,
  type GrantSigningKey,
  type GrantVerifyCtx,
} from "./grant.js";

export {
  checkUpload,
  SafetyError,
  sniff,
  type CheckUploadInput,
  type CheckUploadResult,
  type SafetyErrorReason,
  type SniffResult,
} from "./safety.js";

export {
  STORAGE_DIAGNOSTIC_CODES,
  STORAGE_REASON_CODE,
  isStorageMappedReason,
  storageCodeForReason,
  storageFaultForCode,
  storageRefusalFields,
  storageRepairForCode,
  KST_STORAGE_PROVIDER_INCONSISTENT,
  KST_STORAGE_SWEEPER_FAILED,
  KST_STORAGE_OBJECT_MISSING,
  type StorageDiagnosticCode,
  type StorageMappedReason,
  type StorageRefusalFields,
  type StorageRepair,
} from "./diagnostics.js";

export {
  executeLifecycleDelete,
  StorageSweeper,
  type StorageSweepDiagnostic,
  type StorageSweeperOptions,
  type SweepObjectOutcome,
  type SweepTickResult,
} from "./storage-sweeper.js";
