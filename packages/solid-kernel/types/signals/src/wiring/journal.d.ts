import { type ReactiveIdentity } from "../core/instrument.js";
import type { JournalConfig, JournalSession, StimulusToken } from "./types.js";
export type { JournalConfig, JournalDiagnostic, JournalLimits, JournalOverflowDiagnostic, JournalSettlingCapDiagnostic, JournalSession, StimulusToken } from "./types.js";
export { CANONICAL_BUDGET_EXCEEDED, encodeCanonicalReactiveValue, UNHASHABLE, type CanonicalValueInspection } from "./canonical.js";
export { TERMINAL_BREACH_SITE_LIMITS } from "./breach-sites.js";
export type Cause = {
    kind: "explicit";
    site: string;
} | {
    kind: "unattributed";
    site: string;
} | {
    kind: "async-resume";
    txn: number;
} | {
    kind: "async-resume-unavailable";
};
export interface Edge {
    consumer: ReactiveIdentity;
    producer: ReactiveIdentity;
    ordinal: number;
}
export interface TxnRecord {
    txnId: number;
    cause: Cause;
    rounds: number;
    capValue: number;
    capVerdict: "ok" | "breached";
    halt?: {
        diagnostic: "KST_SETTLING_ROUND_LIMIT_EXCEEDED";
        sites: readonly ReactiveIdentity[];
        sitesComplete: boolean;
    };
    commits: {
        cell: ReactiveIdentity;
        valueHash: string;
        round: number;
    }[];
    edgesAdded: Edge[];
    edgesRemoved: Edge[];
    staleConservative: ReactiveIdentity[];
    occurrences: Record<string, ReactiveIdentity[]>;
    disposed: ReactiveIdentity[];
    transitions: {
        kind: "opened" | "parked" | "completed";
        id: number;
    }[];
    suspensions: ReactiveIdentity[];
    /** Present when the host deliberately selected authored-only identity coverage. */
    frameworkIdentitiesOmitted?: true;
    heapEmptyAtExit: boolean;
    complete: boolean;
    overflow?: {
        recordedBytes: number;
        limit: number;
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    };
    stateRoot: string | null;
    stateRootUnavailable?: {
        since: number;
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    } | {
        since: number;
        reason: "object-identifier-space-unavailable";
    };
    dependencyHistoryUnavailable?: {
        since: number;
        diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    } | {
        since: number;
        reason: "object-identifier-space-unavailable";
    };
    objectIdentifierSpaceUnavailable?: {
        since: number;
    };
    /** Certification mode only: every read, in order. Absent otherwise. */
    reads?: {
        consumer: ReactiveIdentity;
        producer: ReactiveIdentity;
    }[];
}
export interface RetentionHole {
    readonly kind: "retention-hole";
    readonly first: number;
    readonly last: number;
    readonly reasons: readonly ("count" | "bytes")[];
    readonly before: number | null;
    readonly after: number | null;
}
export interface JournalProofRequest {
    readonly from: number;
    readonly through: number | "latest";
}
export type JournalProofResult = {
    readonly kind: "complete";
    readonly transactions: readonly TxnRecord[];
} | {
    readonly kind: "incomplete";
    readonly observations: readonly TxnRecord[];
    readonly interruptions: readonly (RetentionHole | {
        readonly kind: "transaction-overflow";
        readonly transaction: number;
        readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    } | ({
        readonly kind: "state-root-unavailable";
    } & ({
        readonly since: number;
        readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    } | {
        readonly since: number;
        readonly reason: "object-identifier-space-unavailable";
    })) | ({
        readonly kind: "dependency-history-unavailable";
    } & ({
        readonly since: number;
        readonly diagnostic: "KST_REACTIVE_EVIDENCE_LIMIT_EXCEEDED";
    } | {
        readonly since: number;
        readonly reason: "object-identifier-space-unavailable";
    })) | {
        readonly kind: "async-cause-unavailable";
        readonly transaction: number;
    } | {
        readonly kind: "transaction-identifier-space-unavailable";
        readonly since: number;
    } | {
        readonly kind: "object-identifier-space-unavailable";
        readonly since: number;
    } | {
        readonly kind: "open-transaction";
        readonly transaction: number;
    } | {
        readonly kind: "discontinuity";
        readonly transaction: number;
    })[];
};
export declare const DEFAULT_SETTLING_ROUNDS = 100;
/**
 * Marks `owner` as the root of a host or authored reactive scope. A boundary marks its own fresh
 * owner before it creates any node under it.
 */
export declare function markReactiveScope(owner: object, scope: "host" | "authored"): void;
export declare let certificationMode: boolean;
export interface JournalStorageUsage {
    readonly tape: number;
    readonly envelopes: number;
    readonly values: number;
    readonly identities: number;
    readonly sites: number;
    readonly dependencyState: number;
    readonly metadata: number;
    readonly total: number;
}
export declare function journalStorageBytes(): JournalStorageUsage;
/** Test seam: `journalStorageBytes().total` with values and base lists recounted, not tracked. */
export declare function recountedJournalStorageBytes(): number;
export declare function installJournal(config: JournalConfig): JournalSession;
export declare function wiringInstalled(): boolean;
export declare function setCertificationMode(on: boolean): void;
export declare function resetJournal(): void;
/** Test-only boundary seam; this module is private and the function is not exported by a barrel. */
export declare function __setJournalIdCountersForTest(transaction: number, object: number): void;
export declare function journalRecordCount(): number;
export declare function isDrainActive(): boolean;
export declare function beginStimulus(site: string): StimulusToken;
export declare function beginSuccessor(parent: StimulusToken): StimulusToken;
export declare function endStimulus(token: StimulusToken): void;
export declare function withStimulus<T>(site: string, fn: () => T): T;
/** Bytes the journal currently holds in its typed buffers (not counting `values` refs). */
export declare function journalBytes(): {
    tape: number;
    env: number;
    values: number;
};
export declare function valueHash(v: unknown): string;
/**
 * Materialize the closed transactions in the private donor shape, upgraded to durable identities
 * and production-owned entrances by Tasks 1–2. This replays LIST state
 * from the journal start so `occurrences` carries each recomputed computation's ordered dep list, and
 * derives `edgesAdded`/`edgesRemoved` (with ordinals) from consecutive lists per consumer.
 * O(journal) per call; this is the read side, not the hot path.
 */
export declare function readJournal(): readonly TxnRecord[];
/** A proof read is complete only when every requested transaction is closed, retained and detailed. */
export declare function readJournalProof(request: JournalProofRequest): JournalProofResult;
/** The id of the first retained transaction after a compaction, or 0 if none has happened. */
export declare function journalCompactedBefore(): number;
