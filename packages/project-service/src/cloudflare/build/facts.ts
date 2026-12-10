/**
 * What the tab build takes from the accepted revision the export was made from, instead of reading
 * it back out of the exported tree: the gate's facts, the preview's public environment, and the
 * accepted stylesheet's assets. JSON data, so it crosses into the build's Worker thread.
 */
import {
  acceptedFileRoutePagesV1,
  acceptedServerFunctionModulesV1,
  acceptedTransactionSitesV1,
  type AcceptedFileRoutePageV1,
  type AcceptedTransactionSiteV1,
} from "@karst/authoring/accepted-deploy-facts";
import { projectAssetContentIdV1 } from "@karst/authoring/project-preparation-foundation";
import type { AcceptedProjectHistoryReadOnlyLoadedRevision } from "@karst/authoring/accepted-project-history";

export interface DeployBuildFactsV1 {
  /** The revision's `ssr` setting. */
  readonly ssr: boolean;
  /** The file-page tree the gate admitted; undefined when the revision configures no file routing. */
  readonly pages: readonly AcceptedFileRoutePageV1[] | undefined;
  /** The modules holding a server function, tree-relative. */
  readonly serverModules: readonly string[];
  /** The `PUBLIC_` values the preview serves, which the export does not carry. */
  readonly publicEnvironment: Readonly<Record<string, string>>;
  /**
   * The accepted stylesheet's local assets: each `/__karst/style/<compile input>/<hex>` URL's
   * content hex to the asset's tree path.
   */
  readonly styleAssets: Readonly<Record<string, string>>;
}

/** The revision's facts, with the `PUBLIC_` values of the release the preview serves. */
export function deployBuildFactsV1(
  loaded: AcceptedProjectHistoryReadOnlyLoadedRevision,
  publicEnvironment: Readonly<Record<string, string>>,
): DeployBuildFactsV1 {
  const { admissionConfiguration } = loaded.accepted;
  const normalized = loaded.material.normalized;
  const routing = admissionConfiguration.routing;
  return Object.freeze({
    ssr: admissionConfiguration.ssr,
    pages: routing === undefined ? undefined : acceptedFileRoutePagesV1(normalized, routing),
    serverModules: acceptedServerFunctionModulesV1(normalized),
    publicEnvironment: Object.freeze({ ...publicEnvironment }),
    styleAssets: Object.freeze(
      Object.fromEntries(
        loaded.material.assets.assets.map((asset) => [
          projectAssetContentIdV1(asset.bytes).slice("pa1_b3:".length),
          asset.path,
        ]),
      ),
    ),
  });
}

/** The revision's `"use transaction"` functions, which a Cloudflare Worker cannot run. */
export function deployTransactionSitesV1(
  loaded: AcceptedProjectHistoryReadOnlyLoadedRevision,
): readonly AcceptedTransactionSiteV1[] {
  return acceptedTransactionSitesV1(loaded.material.normalized);
}
