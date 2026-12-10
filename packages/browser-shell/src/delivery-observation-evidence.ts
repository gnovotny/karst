/**
 * A region delivery's server observation evidence (contract `@karst/atlas`
 * `ssr-observation-evidence`). The page observation lives in the installed client library
 * (`@karst/client-runtime` `documentPageObservation`); the shell reaches it through its global
 * key, so the shell bundle carries no observation code. Undefined when the page tracks nothing.
 */
import type {
  PageObservationRuntime,
  ServerEvidenceAttempt,
} from "@karst/client-runtime/page-observation";
import { workMark } from "@karst/crypto/work";

export function deliveryObservationEvidenceV1(
  deliveryId: string,
  versionId: string,
  cursor: Readonly<{ epoch: string; seq: number }>,
): ServerEvidenceAttempt | undefined {
  const page = (globalThis as Record<symbol, unknown>)[
    Symbol.for("karst.runtime-observation.page")
  ] as PageObservationRuntime | undefined;
  if (page?.tracking !== true || typeof document === "undefined") return undefined;
  // The delivery open names the release and promotion cursor the delivery renders: its rows' basis.
  return page.serverAttempt(
    document.body,
    deliveryId,
    Object.freeze({
      kind: "project" as const,
      versionId: versionId as `b3:${string}`,
      serverCursor: Object.freeze({ epoch: cursor.epoch, seq: cursor.seq }),
    }),
    (diagnostic) =>
      workMark("browser.observation-evidence-refused", {
        code: diagnostic.code,
        attempt: deliveryId,
      }),
  );
}
