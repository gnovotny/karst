let disabledDepth = 0;
let viewDepth = 0;

/**
 * Run a subtree with ordinary Solid host lifetime, compiled bodies nested in it included. The
 * boundary is synchronous by design.
 */
export function withoutHostRetention<T>(run: () => T): T {
  disabledDepth += 1;
  try {
    return run();
  } finally {
    disabledDepth -= 1;
  }
}

/**
 * Run an interpreted view's entry render with ordinary Solid host lifetime for the DOM the view
 * itself makes. A compiled body the view renders opens its own pass and retains its hosts
 * (`suspendViewHostRetention`): skipped there, its first render would record no host and its first
 * patch would mint every node again.
 */
export function withoutViewHostRetention<T>(run: () => T): T {
  viewDepth += 1;
  try {
    return run();
  } finally {
    viewDepth -= 1;
  }
}

/** A compiled body opens: the view opt-out stops here. Returns what `resumeViewHostRetention` takes. */
export function suspendViewHostRetention(): number {
  const suspended = viewDepth;
  viewDepth = 0;
  return suspended;
}

/** The compiled body closed: the enclosing view's opt-out applies again. */
export function resumeViewHostRetention(suspended: number): void {
  viewDepth = suspended;
}

export function hostRetentionDisabled(): boolean {
  return disabledDepth !== 0 || viewDepth !== 0;
}
