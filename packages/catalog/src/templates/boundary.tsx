import type { JSX } from "@solidjs/web";
import { Errored, Loading } from "solid-js";
import { ErrorState, LoadingState } from "karst/catalog";
import { hole } from "karst/templates";

/**
 * Shows skeleton rows while its content loads (after a 360 ms grace) and, if it fails, a
 * danger icon, "Something went wrong.", the error message and Try again.
 */
export function Boundary() {
  return (
    <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
      <Loading fallback={<LoadingState shape="rows" />}>
        {hole<JSX.Element>("content", {
          doc: "The content that loads; Try again reruns it after an error.",
        })}
      </Loading>
    </Errored>
  );
}
