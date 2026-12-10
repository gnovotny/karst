// Vitest global setup of every project (`sharedGlobalSetup` in `vitest.shared.ts`): regenerate
// `packages/authoring-surface/src/prompt-fragments.gen.ts` from `prompts/*.md` before any test loads
// it, so a run after a prompt edit tests the edited text. A malformed prompt file fails the run here,
// naming its file and line. The write happens only when the module changes.
import { generatePromptFragments } from "./gen-prompt-fragments.mjs";

export default function setup() {
  generatePromptFragments();
}
