// Sandbox-origin entry. The Node side calls `discovery.run(module, args)`, which imports
// `steps/<module>`, beside this file, on this origin and calls its default export inside this document.
window.discovery = {
  crossOriginIsolated: self.crossOriginIsolated,
  async run(module, args) {
    const step = await import(`./steps/${module}`);
    return step.default(args ?? {});
  },
};
document.documentElement.dataset.discoveryReady = "true";
