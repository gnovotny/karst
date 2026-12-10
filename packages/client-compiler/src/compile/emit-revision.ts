import { ClientCompileError } from "./contracts";
import type { EmitRevisionInput, EmitRevisionOutput } from "./contracts";
import {
  emitClaimPartition as emitClaimPartitionCore,
  emitRevision as emitRevisionCore,
  emitRevisionUnlinked as emitRevisionUnlinkedCore,
  type EcosystemBundleBuilder,
  type AcceptedClientLinkV1,
  type ClientEmissionControlV1,
} from "./emit-revision-core";
import type { ClientCompileJobRestoreV1 } from "./compile-job-restore";

export { babelDuplicateBindingName } from "./declaration-job";
export {
  originalPositionFor,
  remapMapToFinal,
  clientCompiledOwnerCompileUnitV1,
  clientLinkScanCompileUnitV1,
  acceptClientLinkedModuleV1,
  emitClientClaimAuthorityArtifactV1,
  isAuthenticClientCompiledOwnerV1,
  materializeClientLinkCompositionV1,
  retainedClientLinkMaterializationV1,
  materializeClientIslandLinkMetadataV1,
  type BuildEcosystemOptions,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "./emit-revision-core";

const refuseUncomposedEcosystem: EcosystemBundleBuilder = async () => {
  throw new ClientCompileError(
    "<ecosystem>",
    "transpile",
    "ecosystem bundling authority is not composed on this Session boundary",
  );
};

function requiredLibrary(authority: EcosystemBundleBuilder) {
  if (authority.library === undefined) {
    throw new ClientCompileError(
      "<library>",
      "transpile",
      "installed client library authority is not composed",
    );
  }
  return authority.library;
}

export async function emitRevision(
  input: EmitRevisionInput,
  buildEcosystemBundle: EcosystemBundleBuilder = refuseUncomposedEcosystem,
  ecosystemOverride?: EmitRevisionOutput["ecosystem"],
  restored?: ClientCompileJobRestoreV1,
  acceptedClient?: AcceptedClientLinkV1,
  /** `signal` is read after each await; an abort rejects with `ClientEmissionCancelledError`. */
  control?: ClientEmissionControlV1,
): Promise<EmitRevisionOutput> {
  const library = requiredLibrary(buildEcosystemBundle);
  return emitRevisionCore(
    input,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
    restored,
    acceptedClient,
    control,
  );
}

/**
 * Compile an island's complete owner set without linking an unserved whole-root module or the
 * per-slot delta modules, which a UI projection does not publish.
 */
export async function emitRevisionUnlinked(
  input: EmitRevisionInput,
  buildEcosystemBundle: EcosystemBundleBuilder = refuseUncomposedEcosystem,
  ecosystemOverride?: EmitRevisionOutput["ecosystem"],
  restored?: ClientCompileJobRestoreV1,
  control?: ClientEmissionControlV1,
): Promise<Omit<EmitRevisionOutput, "cold">> {
  return emitRevisionUnlinkedCore(
    input,
    requiredLibrary(buildEcosystemBundle),
    buildEcosystemBundle,
    ecosystemOverride,
    restored,
    control,
  );
}

export async function emitClaimPartition(
  input: EmitRevisionInput,
  sourceOwnerPath: string,
  buildEcosystemBundle: EcosystemBundleBuilder = refuseUncomposedEcosystem,
  ecosystemOverride?: EmitRevisionOutput["ecosystem"],
  observe?: (operation: "compile" | "emit", path: string) => void,
): Promise<import("./contracts").ClientCompiledOwnerEmissionV1> {
  const library = requiredLibrary(buildEcosystemBundle);
  return emitClaimPartitionCore(
    input,
    sourceOwnerPath,
    library,
    buildEcosystemBundle,
    ecosystemOverride,
    observe,
  );
}
