/** Producer-specific commit evidence, meaningful only within one generation. */
export interface QueryCommitFrontier<Token = unknown> {
  readonly generation: number;
  readonly token: Token;
}
