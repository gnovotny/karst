/** A regenerated catalog style contract, as a catalog edit produces one: another theme radius, ids recomputed. */
import { hashCanonicalId } from "@karst/crypto";

import {
  CATALOG_CANDIDATE_STYLE_CONTRACT,
  catalogStyleContractId,
  closeCatalogCandidateStyleContract,
} from "../src/catalog-style-contract-value";

const utf8 = new TextEncoder();

export const EDITED_THEME_CSS = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.theme.css.replace(
  "--radius: 0.5rem;",
  "--radius: 0.6rem;",
);

export function reidentifyContract(
  changed: Omit<typeof CATALOG_CANDIDATE_STYLE_CONTRACT, "id">,
): typeof CATALOG_CANDIDATE_STYLE_CONTRACT {
  return {
    ...changed,
    id: catalogStyleContractId(changed),
  } as typeof CATALOG_CANDIDATE_STYLE_CONTRACT;
}

const { id: _generatedId, ...projection } = CATALOG_CANDIDATE_STYLE_CONTRACT;
const editedTheme = utf8.encode(EDITED_THEME_CSS);
export const EDITED_CATALOG_CONTRACT = closeCatalogCandidateStyleContract(
  reidentifyContract({
    ...projection,
    stylesheet: {
      ...projection.stylesheet,
      theme: {
        ...projection.stylesheet.theme,
        css: EDITED_THEME_CSS,
        byteLength: editedTheme.byteLength,
        contentId: hashCanonicalId("b3:", editedTheme),
      },
    },
  }),
);
