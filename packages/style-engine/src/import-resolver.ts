import { hashCanonicalId } from "@karst/crypto";
import type { ResolvedStyleImport, StylesheetId, StylesheetNF } from "@karst/nf-transform";
import { encodeRetainedStylesheet } from "./stylesheet-identity";

import { printStylesheetNF } from "./stylesheet-nf";

export function stylesheetIdOf(
  nf: StylesheetNF,
  imports: readonly ResolvedStyleImport[],
): StylesheetId {
  return hashCanonicalId(
    "b3:",
    encodeRetainedStylesheet({ canonicalCss: printStylesheetNF(nf), imports }),
  ) as StylesheetId;
}
