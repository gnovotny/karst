// How a view settles dependency changes a step left waiting for the person's confirmation. Where a
// view provides `DependencyChangesContext` (Helm), a held `dependency_*` step offers Review, and
// its turn reads the changes' endings (`TurnActivityInput.dependencyEndings`); without it the step
// keeps its "Asked to confirm" sentence and offers nothing.

import { createContext, type Accessor } from "solid-js";
import type { DependencyEndings } from "./activity-model";

export interface DependencyChanges {
  /** The endings known so far; a new map when one more is known. */
  readonly endings: Accessor<DependencyEndings>;
  /**
   * A mounted step waits on `changeId`'s ending: the view reads it until it is known. Returns the
   * release, which the step calls when it unmounts.
   */
  watch(changeId: string): () => void;
  /** Opens the person's review of the held change. */
  review(changeId: string): void;
}

/** Read by a held dependency step and by the views that build turns; null offers nothing. */
export const DependencyChangesContext = createContext<DependencyChanges | null>(null);
