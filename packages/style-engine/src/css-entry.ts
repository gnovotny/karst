import type { NormStylesheetFile } from "@karst/nf-transform";

import type { StyleResult } from "./model";
import { stylesheetIdOf } from "./import-resolver";
import { normalizeStylesheetSyntax } from "./stylesheet-nf";

/** Non-authored virtual root consumed by the selected style CSS compiler. */
export const INTERNAL_CSS_ENTRY_PATH = "@karst/internal/css-entry.css" as const;

/**
 * Normalize the derived virtual root without applying the legacy authored-root import grammar.
 * Relative imports are resolved later by the frozen graph; the empty legacy import roster is
 * intentional, while the stylesheet NF still commits exact ordered root syntax.
 */
export function normalizeInternalCssEntry(source: string): StyleResult<NormStylesheetFile> {
  const normalized = normalizeStylesheetSyntax(source);
  if (!normalized.ok) return normalized;
  const imports = Object.freeze([]);
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      path: "style.css" as const,
      stylesheetId: stylesheetIdOf(normalized.value.nf, imports),
      nf: normalized.value.nf,
      imports,
      acceptedSource: source,
      provenance: normalized.value.provenance,
    }),
    warnings: Object.freeze([...normalized.warnings]),
  });
}
