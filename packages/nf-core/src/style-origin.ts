/** Durable provenance for a proposed project patch. */
export type PatchOrigin = "session" | "end-user";

/** Trust tier carried from patch provenance to style candidate attribution. */
export type GenerationTier = "workspace-author" | "end-user";
