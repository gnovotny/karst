// KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE, browser-node's coded refusal. A leaf module, so builtins and the loader can both use it.

/** KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser-node cannot provide `subject` (a builtin, a member of one, a module). */
export function layerRefusal(reason: string, subject: string, cause?: unknown): Error {
  const params = { component: "browser-node-layer", reason, subject };
  const repair = { id: "report-system-fault", params };
  return Object.assign(
    new Error(
      `KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE: browser Node layer cannot provide ${reason} ${subject}`,
      { cause },
    ),
    {
      code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
      fault: "system",
      params,
      repair,
      metadata: { fault: "system", params, repair },
    },
  );
}
