// A CommonJS program whose only remaining work is a floating `import()` keeps running until it loads.
void import("node:path").then((ns) =>
  import("./common.cjs").then((common) => {
    process.stdout.write(`imported ${typeof ns.join} ${typeof common.report}\n`);
  }),
);
