import type { ReleaseImageId } from "@karst/atlas";

import type { NormNode } from "./node";

export interface NfProjectEnvelope {
  readonly files: readonly {
    readonly path: string;
    readonly module: NormNode;
    readonly imports: readonly {
      readonly local: string;
      readonly imported: string;
      readonly specifier: string;
    }[];
  }[];
  /**
   * Each module's exported declaration names, one row per (name, module), ordered by name then
   * module. Two modules may export one name: a row is found by module and name together.
   */
  readonly exports: readonly { readonly name: string; readonly modulePath: string }[];
}

/** ABI of a callable export linked by exact call. The only ABI application linked NF admits. */
export type NfCallAbi = "linked-call/1";

/**
 * ABI of a non-callable export (store, context, constant) bound live: the
 * binding reads the owner's current export, never a copy.
 * Only program qualification admits it.
 */
export type NfLiveValueAbi = "live-value/1";

/** ABI of one external link row. Entries are always callable (`NfCallAbi`). */
export type NfExternalAbi = NfCallAbi | NfLiveValueAbi;

export interface PartitionManifest {
  readonly partitionId: string;
  readonly projection: "server" | "client";
  readonly ownedModules: readonly {
    readonly modulePath: string;
    readonly moduleId: string;
  }[];
  readonly owned: readonly {
    readonly modulePath: string;
    readonly localName: string;
    readonly nodeId: string;
    readonly cellKind: "definition" | "state";
  }[];
  readonly entries: readonly {
    readonly entryId: string;
    readonly modulePath: string;
    readonly exportName: string;
    readonly callAbi: "linked-call/1";
  }[];
  readonly externalPartitions: readonly ExternalPartitionDependency[];
  readonly partitionDependencyEdges: readonly {
    readonly fromPartitionId: string;
    readonly toPartitionId: string;
  }[];
  readonly environment: readonly EnvironmentBindingRequirement[];
  /**
   * Declaration-grain linking only (linking ABI
   * `nf-declaration-grain/2`): client references to server-owned
   * declarations of the same program. Absent on every application
   * manifest; the application codec refuses it.
   */
  readonly crossHostLinks?: readonly CrossHostLinkRequirement[];
}

/**
 * One client-to-server link inside a program:
 * the client local `localName` in `importingModulePath` names the server
 * projection's entry `entryId`, which targets `serverModulePath#serverLocalName`.
 * Server-to-client links do not exist.
 */
export interface CrossHostLinkRequirement {
  readonly localSlot: string;
  readonly importingModulePath: string;
  readonly localName: string;
  readonly serverPartitionId: string;
  readonly serverModulePath: string;
  readonly serverLocalName: string;
  readonly entryId: string;
  /**
   * How the client reaches the entry (`NfCrossHostRowV1["call"]`), on a link a record view decoded
   * from its unit. A link that goes by server reference (`operation`, `query`) keeps its call when
   * only `entryId` changes; one without `call` or with `program` resolves by `entryId`.
   */
  readonly call?: NfCrossHostCallV1;
}

/** How a client reaches a server entry: programs by `entryId`, application stubs by their row. */
export type NfCrossHostCallV1 =
  | { readonly kind: "program" }
  | { readonly kind: "operation"; readonly serverReferenceId: string }
  | { readonly kind: "query"; readonly queryId: string };

export type ExternalPartitionTarget =
  | {
      readonly kind: "same-image";
      readonly partitionId: string;
    }
  | {
      readonly kind: "external-image";
      readonly releaseImageId: ReleaseImageId;
      readonly partitionId: string;
    };

export interface ExternalPartitionDependency {
  readonly localSlot: string;
  readonly importingModulePath: string;
  readonly localName: string;
  readonly target: ExternalPartitionTarget;
  readonly exportName: string;
  readonly callAbi: NfExternalAbi;
}

export interface EnvironmentBindingRequirement {
  readonly localSlot: string;
  readonly importingModulePath: string;
  readonly localName: string;
  readonly specifier: string;
  readonly importedName: string;
  readonly bindingClass: "capability" | "library";
}

export interface BindingRef {
  readonly modulePath: string;
  readonly localName: string;
}

export type LinkedBinding =
  | { readonly kind: "internal-cell"; readonly from: BindingRef; readonly to: BindingRef }
  | {
      readonly kind: "external-export";
      readonly from: BindingRef;
      readonly target: ExternalPartitionTarget;
      /**
       * The module that declares the export. A partition may hold many modules (a program's
       * and the application server's ESM partition do; the application client has one per ESM module) and
       * two of them may export one name, so the row is identified by this path and
       * `exportName` together.
       * A binding of an assembled record view takes it from the record's `externalTargets` row
       * (`@karst/nf-interpreter` record view).
       */
      readonly targetModulePath: string;
      readonly exportName: string;
      readonly callAbi: NfExternalAbi;
    }
  | {
      readonly kind: "environment";
      readonly from: BindingRef;
      readonly slot: string;
      readonly bindingClass: "capability" | "library";
    };

export interface NfModule {
  readonly path: string;
  /**
   * Complete normalized top-level body in authored source order. Under the
   * declaration-grain linking ABI, the partition's own statements of that body, still in
   * source order. Never sort this array.
   */
  readonly body: readonly NormNode[];
  readonly exports: readonly { readonly exportName: string; readonly localName: string }[];
  /**
   * The partition module each literal `import()` specifier of the body names
   * (`NfUnitV1.dynamicImports`). Absent: none.
   */
  readonly dynamicImports?: readonly { readonly specifier: string; readonly modulePath: string }[];
}

export type ModuleInitializationStep =
  | { readonly kind: "allocate"; readonly modulePath: string }
  | { readonly kind: "hoist"; readonly modulePath: string; readonly localName: string }
  | { readonly kind: "alias"; readonly binding: LinkedBinding }
  | { readonly kind: "evaluate"; readonly modulePath: string };

export interface NfEntry {
  readonly entryId: string;
  readonly target: BindingRef;
  readonly callAbi: "linked-call/1";
}

export type NfQualificationReason =
  | "missing-binding"
  | "duplicate-binding"
  | "ownership-gap"
  | "ownership-overlap"
  | "mixed-module-ownership"
  | "invalid-entry"
  | "dependency-cycle"
  | "unsupported-construct"
  | "unsupported-external-binding"
  | "unsupported-profile"
  | "unsupported-projection"
  | "conflicting-execution-directives"
  | "conflicting-profile-directives"
  | "program-esm-directive"
  | "unsupported-execution-directive-scope"
  /**
   * A server form other than a top-level `"use server"` function (relaxed profile; strict-profile
   * inline sites). `replacement` names the fix.
   */
  | "unsupported-server-form"
  /**
   * Relaxed profile: a free reference names no declaration, import or link and
   * is not a row of the projection's exact ambient table.
   */
  | "unknown-global";

/**
 * KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-projection` repair params for a module server rendering reaches that is not
 * ESM on both hosts. SSR does not render interpreted modules yet: the repair is the project
 * setting `execution.defaultExecutor: "esm"` or the module's `"use esm"` directive.
 */
export function ssrInterpretedModuleRepairParamsV1(modulePath: string) {
  return Object.freeze({
    reason: "unsupported-projection" as const,
    projection: "ssr" as const,
    modulePath,
    setting: "execution.defaultExecutor" as const,
    value: "esm" as const,
    directive: "use esm" as const,
    replacement:
      `set "execution": { "defaultExecutor": "esm" } in karst.config.json, or add "use esm" to ${modulePath}; ` +
      "server rendering does not render interpreted modules yet",
  });
}

export type NfAdmissionInvariantReason =
  | "project-envelope-mismatch"
  | "profile-descriptor-mismatch";

export interface ResourcePosture {
  readonly fuel: number;
  readonly allocation: number;
  readonly deadlineMs: number;
  readonly nfMetering: "deterministic" | "disabled";
  readonly externalMetering: "worker-ops-ceilings-only";
}

export interface NfExecutionProfile {
  readonly id: "bounded-nf/server-v1";
  readonly interpreterAbi: string;
  readonly workerEnvironmentAbi: string;
  readonly externalCallAbi: "linked-call/1";
  readonly projection: "server";
  readonly interpreterAmbientAuthority: "none";
  readonly externalTargetTrust: "permissive-server-module";
  readonly capabilityPolicyId: string;
  readonly activationResources: ResourcePosture;
  readonly invocationResources: ResourcePosture;
}

/** Resource posture of one relaxed activation or entry meter: deterministic NF metering only. */
export interface MeteredResourcePosture {
  readonly fuel: number;
  readonly allocation: number;
  readonly deadlineMs: number;
  readonly nfMetering: "deterministic";
}

/**
 * The relaxed client profile's entry budget, application and program alike. Every interpreted entry
 * of one browser task shares it, so a first render or a root re-run of the whole page is charged
 * once: 100,000 refused a 1,000-row page (about 4,000 elements) with KST_FUEL_EXHAUSTED.
 */
export const RELAXED_CLIENT_INVOCATION_RESOURCES: MeteredResourcePosture = Object.freeze({
  fuel: 1_000_000,
  allocation: 1_000_000,
  deadlineMs: 5_000,
  nfMetering: "deterministic",
});

/**
 * The one relaxed profile id. Its ambient tables
 * (`@karst/nf-interpreter/evaluator` `RELAXED_AMBIENT_TABLES`) and evaluator semantics are
 * part of its meaning, so a change that would refuse or rebind an admitted record mints a
 * new id. `relaxed/v10` binds the client `globalThis` to the realm's global object,
 * every browser value global, the frozen-data `import.meta.env` and server `process` rows, the
 * server Fetch bindings that relaxed HTTP handlers read, construct and return (`Request`,
 * `Response`, `Headers`, `ReadableStream`, `Blob`, `File`, `FormData`), the server
 * authority-free intrinsics (encoding, typed arrays and `DataView`, cloning, URI, `RegExp`,
 * `BigInt`, `Reflect`, the weak collections, `AggregateError`, `DOMException`), the client
 * `Blob` binding, locale-formatting semantics, the
 * native members of `RELAXED_NATIVE_MEMBERS`, and a `sort` that charges its copy and comparisons,
 * which refuses a large `sort` an earlier id ran free. A read of a `RegExp` legacy static
 * refuses, which an earlier id ran on the client. It has no interpreter class helpers `cn` and `cx` (authored code imports `cn` from
 * `karst/catalog`). Earlier profile ids are retired: a revision saved under them refuses at
 * requalification.
 */
export const RELAXED_PROFILE_ID = "relaxed/v10" as const;

/**
 * Relaxed execution profile: the `relaxed` member of a
 * `SharedNfExecutionProfile`, a sibling of the strict `NfExecutionProfile`.
 * It selects the shared evaluator's relaxed crossings and one host projection; it
 * claims neither confinement nor frozen-input isolation.
 */
export interface RelaxedNfExecutionProfile {
  readonly id: typeof RELAXED_PROFILE_ID;
  readonly projection: "client" | "server";
  readonly interpreterAbi: string;
  readonly crossing: "relaxed";
  readonly externalCallAbi: NfCallAbi;
  readonly liveValueAbi: NfLiveValueAbi;
  readonly activationResources: MeteredResourcePosture;
  readonly invocationResources: MeteredResourcePosture;
}

export interface NfExternalTargetDescriptor {
  readonly target: ExternalPartitionTarget;
  readonly exportName: string;
  readonly callAbi: NfExternalAbi;
}

export interface NfDiagnostic {
  readonly code: "KST_EXECUTION_PROFILE_UNSUPPORTED" | "KST_ADMISSION_ARTIFACT_MISMATCH";
  readonly fault: "user" | "system";
  readonly reason: NfQualificationReason | NfAdmissionInvariantReason;
  readonly modulePath?: string;
  readonly localName?: string;
  readonly repair: { readonly id: string; readonly params: Readonly<Record<string, unknown>> };
}

/**
 * The program ABI marks declaration-grain linking: a module's `body` holds only
 * the partition's own statements and the partition may carry
 * `crossHostLinks`. Only program qualification accepts it.
 */
export type NfLinkingAbi = "nf-application/2" | "nf-declaration-grain/2";

export interface NfRecordView {
  readonly abi: NfLinkingAbi;
  readonly linkerAbi: "nf-linker/2";
  readonly project: NfProjectEnvelope;
  readonly partition: PartitionManifest;
  readonly modules: readonly NfModule[];
  readonly bindings: readonly LinkedBinding[];
  readonly initialization: readonly ModuleInitializationStep[];
  readonly entries: readonly NfEntry[];
}
