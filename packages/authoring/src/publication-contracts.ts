import type { CandidateTypings } from "./rederive-contracts";
import type { OwnedDirectory } from "@karst/os";

export type { CandidateTypings } from "./rederive-contracts";

export type TypingsFreshness = "fresh" | "stale";

export interface TypingsPublishRequest {
  readonly typings: CandidateTypings;
  readonly freshness: TypingsFreshness;
}

export interface CandidatePublicationFence {
  readonly signal: AbortSignal;
  isCurrent(): boolean;
}

export type TypingsPublishResult =
  | { readonly kind: "published"; readonly outputPath: string }
  | { readonly kind: "unchanged"; readonly outputPath: string }
  | { readonly kind: "obsolete" };

export interface CandidateTypingsPublisher {
  readonly outputPath: string;
  publish(
    request: TypingsPublishRequest,
    fence: CandidatePublicationFence,
  ): Promise<TypingsPublishResult>;
}

export declare function createFsCandidateTypingsPublisher(input: {
  readonly outputPath: string;
  readonly ownedDirectory?: Pick<OwnedDirectory, "openPath">;
}): CandidateTypingsPublisher;
