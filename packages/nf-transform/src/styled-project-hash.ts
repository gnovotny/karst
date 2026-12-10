import {
  hashCanonicalId,
  canonicalIdDigest,
  encodeCanonicalDigest,
  idToDigest,
  uvarint,
} from "@karst/crypto";
import { asStyledProjectId, type StyledProjectId } from "@karst/atlas";

import { canonicalFileOrder, type NormFile } from "./project";
import type { NormStylesheetFile, StylesheetId } from "./stylesheet";

const STYLED_PROJECT_DOMAIN = "styled-project-v1";
const PROJECT_ID_PREFIX = "prj_";
const MODULE_TUPLE_ARITY = 2;
const STYLESHEET_TUPLE_ARITY = 3;
const utf8 = new TextEncoder();

function framedText(value: string): readonly Uint8Array[] {
  const bytes = utf8.encode(value);
  return [uvarint(bytes.length), bytes];
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/**
 * Whole-project v4 identity payload.
 *
 * The fresh domain prevents a v4 project from silently aliasing the v3
 * `project-v1` identity. Tuple arity frames the ordered module pairs
 * separately from the final `("stylesheet", "style.css", stylesheetId)`
 * element; ids contribute their fixed-width raw 32-byte digests.
 */
export function styledProjectIdPayload(
  modulePairs: ReadonlyArray<readonly [path: string, nfId: string]>,
  stylesheetId: StylesheetId,
): Uint8Array {
  const parts: Uint8Array[] = [
    utf8.encode(STYLED_PROJECT_DOMAIN),
    Uint8Array.of(0),
    uvarint(modulePairs.length + 1),
  ];
  for (const [path, nfId] of modulePairs) {
    parts.push(uvarint(MODULE_TUPLE_ARITY), ...framedText(path), idToDigest(nfId));
  }
  parts.push(
    uvarint(STYLESHEET_TUPLE_ARITY),
    ...framedText("stylesheet"),
    ...framedText("style.css"),
    idToDigest(stylesheetId),
  );
  return join(parts);
}

export interface StyledProjectIdentityInput {
  readonly files: readonly NormFile[];
  readonly stylesheet: Pick<NormStylesheetFile, "stylesheetId">;
}

/** Canonical-order v4 project id over modules plus the normalized stylesheet. */
export async function styledProjectIdOf(
  project: StyledProjectIdentityInput,
): Promise<StyledProjectId> {
  const ordered = canonicalFileOrder(
    project.files.map((file) => ({
      path: file.path,
      source: "",
      file,
    })),
  ).map((entry) => (entry as typeof entry & { readonly file: NormFile }).file);
  const payload = styledProjectIdPayload(
    ordered.map((file) => [file.path, file.nf.id] as const),
    project.stylesheet.stylesheetId,
  );
  const contentId = hashCanonicalId("b3:", payload);
  return asStyledProjectId(
    `${PROJECT_ID_PREFIX}${encodeCanonicalDigest(canonicalIdDigest("b3:", contentId))}`,
  );
}
