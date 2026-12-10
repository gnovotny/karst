/** Worker-side verifier for the closed catalog candidate/style contract. */
import {
  CATALOG_CANDIDATE_STYLE_CONTRACT,
  closeCatalogCandidateStyleContract,
  type CatalogCandidateStyleContract,
} from "./catalog-style-contract-value";

import { OPTIMIZER_PRESET_ID } from "./optimizer.js";
import { TAILWIND_PACKAGE } from "./tailwind-assets.gen";
import {
  NATIVE_SELECTION_POLICY_VERSION,
  LIGHTNINGCSS_PACKAGE,
  OXIDE_PACKAGE,
  type StyleCompileNativeAuthority,
} from "./native-authority";

type CatalogStyleContractDiagnostic = {
  readonly code: "KST_STYLE_COMPILER_PIN_MISMATCH";
  readonly fault: "system";
};

type VerifiedCatalogStyleContract = CatalogCandidateStyleContract;

export type VerifyCatalogStyleContractResult =
  | { readonly ok: true; readonly value: VerifiedCatalogStyleContract }
  | { readonly ok: false; readonly diagnostic: CatalogStyleContractDiagnostic };

/**
 * Only the toolchain pins must equal this build's generated contract. The catalog part (candidates,
 * stylesheet, theme, variables and so the id) may come from a session's regenerated contract.
 */
function matchesPinnedWorkerAuthorities(
  value: CatalogCandidateStyleContract,
  native?: StyleCompileNativeAuthority,
): boolean {
  const production = CATALOG_CANDIDATE_STYLE_CONTRACT;
  const contractMatches =
    value.tailwind.package === TAILWIND_PACKAGE.name &&
    value.tailwind.version === TAILWIND_PACKAGE.version &&
    value.tailwind.integrity === TAILWIND_PACKAGE.integrity &&
    value.tailwind.derivationPolicyId === production.tailwind.derivationPolicyId &&
    value.optimizer.package === LIGHTNINGCSS_PACKAGE.name &&
    value.optimizer.version === LIGHTNINGCSS_PACKAGE.version &&
    value.optimizer.presetId === OPTIMIZER_PRESET_ID &&
    value.scanner.package === OXIDE_PACKAGE.name &&
    value.scanner.version === OXIDE_PACKAGE.version &&
    value.scanner.integrity === production.scanner.integrity &&
    value.scanner.adapterContentId === production.scanner.adapterContentId &&
    value.scanner.adapterPolicy === production.scanner.adapterPolicy &&
    value.scanner.nativeSelectionPolicy === NATIVE_SELECTION_POLICY_VERSION;
  if (!contractMatches || native === undefined) return contractMatches;
  return (
    native.policyVersion === NATIVE_SELECTION_POLICY_VERSION &&
    native.oxide.role === "oxide" &&
    native.oxide.policyVersion === NATIVE_SELECTION_POLICY_VERSION &&
    native.oxide.wrapper.name === value.scanner.package &&
    native.oxide.wrapper.version === value.scanner.version &&
    native.oxide.wrapper.integrity === value.scanner.integrity
  );
}

export function verifyCatalogStyleContract(
  input: unknown,
  expectedId?: string,
  native?: StyleCompileNativeAuthority,
): VerifyCatalogStyleContractResult {
  try {
    const value = closeCatalogCandidateStyleContract(input);
    if (
      (expectedId !== undefined && value.id !== expectedId) ||
      !matchesPinnedWorkerAuthorities(value, native)
    ) {
      throw new Error("catalog contract identity mismatch");
    }
    return Object.freeze({ ok: true, value });
  } catch {
    return Object.freeze({
      ok: false,
      diagnostic: Object.freeze({ code: "KST_STYLE_COMPILER_PIN_MISMATCH", fault: "system" }),
    });
  }
}
