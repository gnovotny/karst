// Attachment binding facts from the NF pass (`attachmentDeclarationFactsV1`), which the identity
// transform consumes, against the facts it computed from Babel scopes before
// (`attachment-babel-facts.ts`), for every potential host of the ESM attachment corpus: the slot
// function and every native control-flow row callback, registered or not.
import { describe, expect, it } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import {
  clientAttachmentHostBindingsV1,
  clientInputForRevision,
} from "../src/compile/client-input";
import { ATTACHMENT_FACT_CORPUS } from "./attachment-fact-corpus";
import {
  babelAttachmentFactsV1,
  LOOP_BINDER_FACTS,
  SHARED_ROW_PARAMETER_FACTS,
  type BabelHostBindings,
} from "./attachment-babel-facts";

const HEAD = Object.freeze({
  sessionId: "attachment-binding-facts",
  walEpoch: "t03",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});

async function declarationsOf(sources: readonly { path: string; source: string }[]) {
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "attachment-binding-facts", activationId: "t03" },
  });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, HEAD);
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "attachment-binding-facts",
    authoredSiteRoster: roster,
    attachmentHooks: true,
    ...(derived.nativeServerReferences === undefined
      ? {}
      : { admittedServerReferences: derived.nativeServerReferences }),
  });
  return input.declarations
    .filter((row) => row.placement !== "scope" && row.placement !== "initializer")
    .filter((row) => row.authoredSites !== undefined)
    .map((row) => ({
      row,
      nf: clientAttachmentHostBindingsV1(row),
      oracle: babelAttachmentFactsV1(row)(),
    }));
}

/**
 * The Babel facts with the NF pass's two deliberate divergences applied, each leaving a binding
 * unaddressable rather than ambiguous:
 * - a `for`/`for...of` binder has no row (Babel named the loop statement's row, which also
 *   declares nothing a correspondence could follow);
 * - a control element with several row-callback children is no host, and those callbacks'
 *   parameters have no row (Babel keyed every one of them by the element's single row).
 */
function expectedOf(oracle: readonly BabelHostBindings[], seen: { loop: number; shared: number }) {
  return oracle
    .filter((host) => !host.shared)
    .map(({ host, bindings }) => ({
      host,
      bindings: bindings.map((binding) => {
        const loop = LOOP_BINDER_FACTS.has(binding);
        const shared = SHARED_ROW_PARAMETER_FACTS.has(binding);
        if (!loop && !shared) return binding;
        if (loop && binding.site !== null) seen.loop += 1;
        if (shared && binding.site !== null) seen.shared += 1;
        return { ...binding, site: null };
      }),
    }));
}

const divergences = { loop: 0, shared: 0 };

describe("attachment binding facts", () => {
  for (const [name, sources] of Object.entries(ATTACHMENT_FACT_CORPUS)) {
    it(`NF facts equal Babel facts for every host of ${name}`, async () => {
      let hosts = 0;
      for (const { row, nf, oracle } of await declarationsOf(sources)) {
        if (nf === undefined) continue;
        expect(nf, row.def).toEqual(expectedOf(oracle, divergences));
        hosts += nf.length;
      }
      expect(hosts).toBeGreaterThan(0);
    });
  }
  it("the corpus exercises both divergences", () => {
    expect(divergences.loop).toBeGreaterThan(0);
    expect(divergences.shared).toBeGreaterThan(0);
  });
});
