// A chat step's Review of a held dependency change: it shows Settings, whose Packages section
// opens its dialog for that change. The chat panel and the Settings tab are separate render roots.
import { showHelmTab } from "./helm-shell";

/** Asks the Packages section to open its dialog for a held change (`takeDependencyReview`). */
export const DEPENDENCY_REVIEW_EVENT = "host:helm-review-dependency-change";
// On the page's global: the chat panel and the Settings tab are separate render roots.
const DEPENDENCY_REVIEW = Symbol.for("karst.helm.dependency-review.v1");
const pageReview = globalThis as { [DEPENDENCY_REVIEW]?: string };

/** Shows Settings and asks its Packages section to open the dialog for `changeId`. */
export function requestDependencyReview(document: Document, changeId: string): void {
  pageReview[DEPENDENCY_REVIEW] = changeId;
  showHelmTab(document, "settings");
  document.dispatchEvent(new CustomEvent(DEPENDENCY_REVIEW_EVENT));
}

/** The held change a Review asked for, taken once. */
export function takeDependencyReview(): string | undefined {
  const changeId = pageReview[DEPENDENCY_REVIEW];
  delete pageReview[DEPENDENCY_REVIEW];
  return changeId;
}
