/** Compiler evidence delivered in the same authenticated module as its site wrapper. */
export interface ForRetentionDescriptor {
  /** A literal, single-parameter selector consisting only of this property path. */
  readonly selectorPath: readonly string[];
}
