import { hashCanonicalFieldTuple, hashCanonicalFieldTupleSync } from "@karst/crypto";
import { encodeTransportValue } from "../index";

const QUERY_ID_DOMAIN = "native-query-projection-v1";
const QUERY_VERSION_DOMAIN = "server-query-version-v1";
const OPERATION_VERSION_DOMAIN = "server-operation-version-v1";
const DIRECTIVE_FUNCTION_ID_DOMAIN = "inline-server-callable-v1";
const QUERY_AUTHORITY = Object.freeze({
  scope: "host-minted" as const,
  narrowing: Object.freeze([
    "activation",
    "anonymous-session",
    "program",
    "query-version",
    "tenant",
  ]),
});
const OPERATION_NARROWING = Object.freeze([
  "activation",
  "anonymous-session",
  "callable-version",
  "program",
  "tenant",
]);
const EXECUTION_VEHICLE = "interpreted-rpc-shell" as const;

export interface NativeArtifactPins {
  /**
   * Artifact-level program binding. Admission and the host query scope narrow by it; no
   * operation version, query version or server reference id includes it.
   */
  readonly programId: string;
  /** Execution epoch whose authority changes callable and query semantics. */
  readonly activationId: string;
}

/** The pin that enters content-derived callable and query identities. */
export type NativeIdentityPins = Pick<NativeArtifactPins, "activationId">;

export interface NativeQueryVersionSource {
  readonly transport: {
    readonly args: unknown;
    readonly result: unknown;
  };
}

export interface NativeOperationVersionSource extends NativeQueryVersionSource {
  readonly declarationId: string;
  readonly effects: {
    readonly direct: readonly string[];
    readonly transitive: readonly string[];
  };
  readonly reachableDeclarationIds: readonly string[];
  /** An immediate callable's commit mode; absent keeps every other callable's identity. */
  readonly commit?: "autocommit";
}

export class NativeQueryIdentityError extends TypeError {
  constructor(field: string, reason: string) {
    super(
      `artifact version derivation refused: ${field} is not encodable by the ` +
        `canonical contract codec (${reason})`,
    );
    this.name = "NativeQueryIdentityError";
  }
}

/** Canonical callable identity for one authored function-level directive site. */
export function nativeDirectiveFunctionId(site: {
  readonly modulePath: string;
  readonly ownerName: string;
  readonly slot: string;
}): string {
  return hashCanonicalFieldTupleSync(DIRECTIVE_FUNCTION_ID_DOMAIN, [
    site.modulePath,
    site.ownerName,
    site.slot,
  ]);
}

function encodedContractField(value: unknown, field: string): string {
  const result = encodeTransportValue(value);
  if (!result.ok) {
    throw new NativeQueryIdentityError(field, result.failure.reason);
  }
  return result.encoded;
}

/**
 * Canonical identity for one admitted native Router-query projection. `site` places a declaration
 * inside a component (its module, component and occurrence); a module-level declaration has none.
 */
export async function nativeRouterQueryId(
  callableId: string,
  declarationId: string,
  routerKey: string,
  site?: string,
): Promise<string> {
  return hashCanonicalFieldTuple(QUERY_ID_DOMAIN, [
    callableId,
    declarationId,
    routerKey,
    ...(site === undefined ? [] : [site]),
  ]);
}

/** Canonical version for the server operation that sources a native query. */
export async function nativeOperationVersion(
  source: NativeOperationVersionSource,
  pins: NativeIdentityPins,
): Promise<string> {
  const fields = [
    source.declarationId,
    encodedContractField(source.transport.args, "operation arguments contract"),
    encodedContractField(source.transport.result, "operation result contract"),
    encodedContractField(source.effects, "operation effects"),
    encodedContractField({ narrowing: OPERATION_NARROWING }, "operation authorization"),
    EXECUTION_VEHICLE,
    pins.activationId,
  ];
  if (source.commit !== undefined) fields.push(source.commit);
  if (source.reachableDeclarationIds.length > 0) {
    fields.push(
      encodedContractField(
        source.reachableDeclarationIds,
        "operation reachable declaration identities",
      ),
    );
  }
  return hashCanonicalFieldTuple(OPERATION_VERSION_DOMAIN, fields);
}

/** Canonical version for one admitted native Router-query projection. */
export async function nativeRouterQueryVersion(
  source: NativeQueryVersionSource,
  operationVersion: string,
  pins: NativeIdentityPins,
  routerKey: string,
): Promise<string> {
  return hashCanonicalFieldTuple(QUERY_VERSION_DOMAIN, [
    encodedContractField(source.transport.args, "query arguments contract"),
    encodedContractField(source.transport.result, "query result contract"),
    operationVersion,
    encodedContractField(QUERY_AUTHORITY, "query authority"),
    pins.activationId,
    routerKey,
  ]);
}
