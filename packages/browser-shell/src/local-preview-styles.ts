/**
 * Program rules for a local preview candidate's `class` tokens (visual editor LP3).
 *
 * Problem: a person types `bg-amber-200` into a heading's `class` field. The candidate renders the
 * token at once, but the page's stylesheet holds only the classes the installed release's source
 * uses, so the heading previews no colour.
 *
 * Example: the candidate's tokens are `["text-xl", "bg-amber-200"]`. The adopted sheet's index
 * covers `text-xl`, so only `bg-amber-200` goes to `/__karst/program/styles`, naming the
 * installed release and its style epoch. The answered rule entry is inserted through the program
 * style registry under the candidate's key, at its sorted position, as a program's would
 * be. When the candidate ends the rule is deleted; a release whose sheet now covers the class
 * styles it from the sheet itself.
 *
 * Rules:
 * - A release whose project sheet is empty styles none of its source's classes: an unselected
 *   project's (no stylesheet, no catalog import) publishes no project CSS, and its style epoch is
 *   the program default corpus, which answers rules for programs only. A literal edit cannot
 *   select a stylesheet, so the saved release's sheet stays empty and the candidate gets no rules
 *   either: nothing is requested and its earlier rules are released.
 * - Only tokens the registry lacks for the release's epoch are requested
 *   ({@link ProgramStyleRegistry.has}): the adopted sheet's index, earlier answers and earlier
 *   no-rule answers all count. A token answered without a rule (a partly typed class) inserts
 *   nothing and is not asked again in that epoch.
 * - Each call supersedes every earlier one (D24: one install per frame, the latest wins). An answer
 *   for a superseded call or an ended candidate is dropped and inserts nothing. The check is
 *   repeated after `beginRevision`, which waits while a release's styles prepare: an answer that
 *   resumes after the release committed and ended the candidate rolls back instead of counting
 *   classes nothing would release.
 * - A request is all or nothing. A refusal (KST_STYLE_EPOCH_MISMATCH `retry-after`, KST_STYLESHEET_SYNTAX_INVALID, KST_STYLE_TRANSFER_INVARIANT_BROKEN) or a
 *   failed request leaves every requested token unstyled, keeps the rules of the candidate's other
 *   tokens, and reports the coded diagnostic; so does a later release that cannot style the
 *   candidate's classes (the registry's stop). Nothing throws past this module, and the save goes
 *   ahead regardless.
 */
import type { ClientRevisionBootDiagnostic } from "@karst/atlas";
import type { ProgramStylesResponseV1 } from "./program-protocol";
import {
  ProgramStyleError,
  programStyleDiagnosticV1,
  requestProgramStylesV1,
  type ProgramStylesV1,
  type ProgramStyleRegistry,
  type ProgramStyleTransaction,
} from "./program-style-registry";

/** The installed release the candidate previews over. */
export interface LocalPreviewStyleReleaseV1 {
  /** The `epochId` of the release's style index (the sheet the registry adopted for it). */
  readonly epochId: string;
  /** One `/styles` request part naming this release: its program gateway's `styles`. */
  readonly send: (epochId: string, classes: readonly string[]) => Promise<ProgramStylesResponseV1>;
}

export interface LocalPreviewStylesOptionsV1 {
  readonly registry: ProgramStyleRegistry;
  /** Receives each coded failure that leaves candidate classes unstyled. */
  readonly report: (diagnostic: ClientRevisionBootDiagnostic) => void;
}

export interface LocalPreviewStylesV1 {
  /**
   * Style `candidate` with its class tokens (the `class` value split on whitespace), replacing
   * the rules of its earlier tokens. Settles once the rules are inserted, the answer is dropped,
   * or the failure is reported; never rejects.
   */
  style(
    candidate: object,
    tokens: readonly string[],
    release: LocalPreviewStyleReleaseV1,
  ): Promise<void>;
  /** The candidate ended: its pending answer is dropped and its rules released. */
  end(candidate: object): void;
}

export function createLocalPreviewStylesV1(
  options: LocalPreviewStylesOptionsV1,
): LocalPreviewStylesV1 {
  const { registry } = options;
  let latest: { readonly candidate: object } | undefined;
  const report = (error: unknown): void => {
    const diagnostic =
      programStyleDiagnosticV1(error) ??
      programStyleDiagnosticV1(
        new ProgramStyleError(error instanceof Error ? error.message : String(error), "coherence"),
      )!;
    try {
      options.report(diagnostic);
    } catch {
      /* reporting never fails the candidate */
    }
  };
  return {
    async style(candidate, tokens, release) {
      const call = { candidate };
      latest = call;
      const current = (): boolean => latest === call;
      const wanted = registry.emptyProjectSheet(release.epochId)
        ? []
        : [...new Set(tokens)].filter((name) => name.length > 0);
      const requested = wanted.filter((name) => !registry.has(release.epochId, name));
      const asked = new Set(requested);
      let answer: ProgramStylesV1 | undefined;
      if (requested.length > 0) {
        try {
          answer = await requestProgramStylesV1(release.epochId, requested, release.send);
        } catch (error) {
          if (current()) report(error);
        }
        if (!current()) return;
      }
      // A refused request styles none of its tokens; the registry already holds the others.
      const held = answer === undefined ? wanted.filter((name) => !asked.has(name)) : wanted;
      const produced = new Set(answer?.classes);
      let transaction: ProgramStyleTransaction;
      try {
        transaction = await registry.beginRevision(
          candidate,
          {
            epochId: release.epochId,
            candidates: held,
            // A requested token the answer left out produces no rule; the registry records it.
            classes: held.filter((name) => !asked.has(name) || produced.has(name)),
            entries: answer?.entries ?? [],
            support: answer?.support ?? [],
          },
          report,
        );
      } catch (error) {
        if (current()) report(error);
        return;
      }
      if (current()) transaction.commit();
      else transaction.rollback();
    },
    end(candidate) {
      if (latest?.candidate === candidate) latest = undefined;
      registry.release(candidate);
    },
  };
}
