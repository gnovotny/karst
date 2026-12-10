import type { LifecycleState } from "./lifecycle.js";

export type DisplayState = Omit<LifecycleState, "screen"> & {
  readonly screen: LifecycleState["screen"] | "checking" | "phone" | "unsupported" | "unconfigured";
};
export function isProgressState(state: DisplayState): boolean;
export function createStatusDisplay(
  render: (state: DisplayState) => void,
): (state: DisplayState) => void;
