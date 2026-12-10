import type { NormalizedProjectInput, NormStylesheetFile, ProjectSource } from "../../src/index";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";

const STANDARD_SOURCE = `@import "tailwindcss";

@theme {
  --spacing-gutter: calc(var(--spacing) * 4);
}
`;

export const STANDARD_TEST_STYLESHEET: NormStylesheetFile = Object.freeze({
  path: "style.css",
  stylesheetId: `b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  nf: Object.freeze({
    version: "stylesheet-nf-v1",
    nodes: Object.freeze([
      Object.freeze({ kind: "import", specifier: "tailwindcss" }),
      Object.freeze({
        kind: "at-rule",
        name: "theme",
        params: Object.freeze([]),
        nodes: Object.freeze([
          Object.freeze({
            kind: "declaration",
            property: "--spacing-gutter",
            value: "calc(var(--spacing) * 4)",
            important: false,
          }),
        ]),
      }),
    ]),
  }),
  imports: Object.freeze([
    Object.freeze({
      specifier: "tailwindcss",
      virtualPath: "tailwindcss",
      contentId: `b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      authorityId: "tailwindcss@4.3.2:test-integrity",
    }),
  ]),
  acceptedSource: STANDARD_SOURCE,
  provenance: Object.freeze({ sourceLength: STANDARD_SOURCE.length, entries: Object.freeze([]) }),
});

export function projectInput(
  modules: ProjectSource,
  stylesheet: NormStylesheetFile = STANDARD_TEST_STYLESHEET,
): NormalizedProjectInput {
  return { modules, stylesheet };
}
