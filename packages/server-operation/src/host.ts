/**
 * OperationHost port — trusted host alone attaches authority.
 * The real server host lives elsewhere; this package defines the port and
 * an optional portable in-memory composition. The privileged `./host` package
 * surface wraps the factory with the mandatory Node Proxy detector.
 */

import { encodeValidatedTuple } from "./canonical-codec";
import type { ServerCallableContract, ServerFunctionRef } from "./contracts";
import { isServerFunctionRef, serverFunctionRefMeta, validateCallableContract } from "./contracts";
import type { ExecutionCoordinator } from "./execution";
import { createExecutionCoordinator, type DomainOp } from "./execution";
import type { SanitizedFault, ValidationFailure } from "./failure";
import { systemFault4724 } from "./failure";
import type { InvocationId } from "./identity";
import { callableIdentityKey, mintInvocationId } from "./identity";
import type { JournalPort } from "./journal";
import { createMemoryJournal } from "./memory-journal";
import type { TransportWalkOptions } from "./transport-walk";
import { validateTransportTuple } from "./transport-value";

export type HostRefValidation =
  | { readonly ok: true; readonly contract: ServerCallableContract }
  | { readonly ok: false; readonly fault: SanitizedFault }
  | { readonly ok: false; readonly validation: ValidationFailure };

export interface OperationHost<TTransactionContext = undefined> {
  /**
   * Validate an opaque ref against the host's admitted catalog. Client-supplied
   * identity/selector material cannot widen attachment.
   */
  validateRef(ref: unknown): HostRefValidation;
  /** Host alone mints InvocationId. App code cannot. */
  mintInvocationId(): InvocationId;
  readonly journal: JournalPort<TTransactionContext>;
  readonly execution: ExecutionCoordinator<TTransactionContext>;
  /**
   * Accept a run: validate args, mint id, durably accept. Returns the id on
   * durable acceptance, or a typed failure before accept.
   */
  acceptRun(
    ref: ServerFunctionRef,
    args: readonly unknown[],
  ): Promise<
    | {
        readonly ok: true;
        readonly invocationId: InvocationId;
        readonly frozenArgs: readonly unknown[];
      }
    | { readonly ok: false; readonly validation: ValidationFailure }
    | { readonly ok: false; readonly fault: SanitizedFault }
  >;
}

export interface MemoryHostOptions<TTransactionContext = undefined> {
  readonly catalog: ReadonlyMap<string, ServerCallableContract>;
  /** Deterministic id prefix for tests; default "inv". */
  readonly idPrefix?: string;
  readonly journal?: JournalPort<TTransactionContext>;
  /** Exact domain op lookup by callable identity key. */
  readonly domainOps?: ReadonlyMap<string, DomainOp<TTransactionContext>>;
}

/**
 * Validate an opaque ref against an admitted catalog keyed by `callableIdentityKey`. The one
 * ladder every host uses: a non-ref or a forged ref is a validation failure, an uncataloged
 * identity is KST_SERVER_TRANSPORT_UNAVAILABLE before acceptance, and a ref whose meta disagrees with its contract is a
 * mismatch. Client-supplied identity material cannot select a contract the catalog lacks.
 */
export function validateCatalogRef(
  ref: unknown,
  catalog: ReadonlyMap<string, ServerCallableContract>,
): HostRefValidation {
  if (!isServerFunctionRef(ref)) {
    return { ok: false, validation: Object.freeze({ reason: "not-opaque-ref" }) };
  }
  const meta = serverFunctionRefMeta(ref);
  if (!meta) {
    return { ok: false, validation: Object.freeze({ reason: "forged-ref" }) };
  }
  // Length-prefixed key so a callableId containing `@` cannot collide.
  const contract = catalog.get(callableIdentityKey(meta));
  if (!contract) {
    return { ok: false, fault: systemFault4724({ phase: "pre-accept" }) };
  }
  if (contract.callableId !== meta.callableId || contract.version !== meta.version) {
    return { ok: false, validation: Object.freeze({ reason: "ref-contract-mismatch" }) };
  }
  return { ok: true, contract };
}

/**
 * In-memory host composition for this package's tests and as a template for
 * the real server host. Not production authority attachment.
 */
export function createMemoryOperationHost<TTransactionContext = undefined>(
  options: MemoryHostOptions<TTransactionContext>,
  walkOptions?: TransportWalkOptions,
): OperationHost<TTransactionContext> {
  const journal =
    options.journal ??
    (createMemoryJournal({
      walkOptions,
    }) as JournalPort<TTransactionContext>);
  const prefix = options.idPrefix ?? "inv";
  let seq = 0;
  /** Per-host uniqueness only — no process-global registry. */
  const minted = new Set<string>();
  const catalog = new Map<string, ServerCallableContract>();
  const domainOps = new Map<string, DomainOp<TTransactionContext>>();

  try {
    for (const [key, rawContract] of options.catalog.entries()) {
      const checked = validateCallableContract(rawContract, walkOptions);
      if (!checked.ok) {
        throw new Error("invalid-contract");
      }
      const identityKey = callableIdentityKey(checked.contract);
      if (key !== identityKey || catalog.has(identityKey)) {
        throw new Error("invalid-catalog-key");
      }
      catalog.set(identityKey, checked.contract);
    }
    for (const [key, domainOp] of options.domainOps?.entries() ?? []) {
      if (!catalog.has(key) || typeof domainOp !== "function") {
        throw new Error("invalid-domain-op-key");
      }
      domainOps.set(key, domainOp);
    }
  } catch {
    // Raw host-configuration/provider errors may contain secrets.
    throw new Error("createMemoryOperationHost: invalid host configuration");
  }

  const execution = createExecutionCoordinator(journal, {
    walkOptions,
    resolveBinding(identity) {
      const key = callableIdentityKey(identity);
      const contract = catalog.get(key);
      const domainOp = domainOps.get(key);
      return contract && domainOp ? { contract, domainOp } : undefined;
    },
  });

  const host: OperationHost<TTransactionContext> = {
    journal,
    execution,

    validateRef(ref: unknown): HostRefValidation {
      return validateCatalogRef(ref, catalog);
    },

    mintInvocationId(): InvocationId {
      seq += 1;
      const raw = `${prefix}:${seq}`;
      if (minted.has(raw)) {
        throw new Error("mintInvocationId: identity already minted in this host");
      }
      minted.add(raw);
      return mintInvocationId(raw);
    },

    async acceptRun(ref, args) {
      const v = host.validateRef(ref);
      if (!v.ok) {
        if ("validation" in v) return { ok: false, validation: v.validation };
        return { ok: false, fault: v.fault };
      }
      const { contract } = v;
      const domainKey = callableIdentityKey({
        callableId: contract.callableId,
        version: contract.version,
      });
      const domainOp = domainOps.get(domainKey);
      if (!domainOp) {
        return {
          ok: false,
          fault: systemFault4724({ phase: "pre-accept" }),
        };
      }
      const validated = validateTransportTuple(args, contract.args, walkOptions);
      if (!validated.ok) {
        return { ok: false, validation: validated.failure };
      }
      const encoded = encodeValidatedTuple(
        validated.value as readonly unknown[],
        contract.args,
        walkOptions,
      );
      if (!encoded.ok) {
        return { ok: false, validation: encoded.failure };
      }
      const invocationId = host.mintInvocationId();

      const acc = await execution.accept({
        invocationId,
        contract,
        encodedArgs: encoded.encoded,
        frozenArgs: validated.value as readonly unknown[],
        domainOp,
      });
      if (!acc.ok) {
        return { ok: false, fault: acc.fault };
      }
      return {
        ok: true,
        invocationId,
        frozenArgs: validated.value as readonly unknown[],
      };
    },
  };

  return host;
}
