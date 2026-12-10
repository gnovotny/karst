// packages/solid-kernel/signals/src/wiring/stimulus.ts — Karst-authored. Explicit stimulus scope.
// Nested scopes are one transaction. `beginStimulus`/`endStimulus` are the split
// enter/finally-exit pair; only the active owner token may end a scope.
export { beginStimulus, endStimulus, withStimulus } from "./journal.js";
export type { StimulusToken } from "./types.js";
