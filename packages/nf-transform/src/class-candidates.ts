import type { GenerationTier, PatchOrigin } from "@karst/nf-core";

/** Tailwind-independent attribution for one statically known class occurrence. */
export interface CandidateSite {
  readonly candidate: string;
  readonly modulePath: string;
  readonly nodeId: string;
  readonly occurrencePath: string;
  readonly attribute: "className" | "class";
  readonly origin: PatchOrigin;
  readonly generationTier: GenerationTier;
  readonly sourceSpan?: { readonly start: number; readonly end: number };
}
