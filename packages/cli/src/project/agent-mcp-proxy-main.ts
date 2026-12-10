#!/usr/bin/env node

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  // One entry serves both roles so the release ships a single proxy artifact.
  if (argv[0] === "--record-session-key" && (argv.length === 2 || argv.length === 5)) {
    const { recordAgentSessionKey } = await import("./agent-mcp-proxy.js");
    await recordAgentSessionKey({
      keyPath: argv[1]!,
      stdin: process.stdin,
      ...(argv.length === 5
        ? {
            providerClaim: {
              clientConfigPath: argv[2]!,
              attachmentId: argv[3]!,
              controlSocketPath: argv[4]!,
            },
          }
        : {}),
    });
    return;
  }
  const configPath = argv[0];
  if (configPath === undefined || argv.length !== 1) {
    throw new Error("usage: karst-agent-mcp-proxy <absolute-mcp-client.json>");
  }
  const { runAgentMcpProxy } = await import("./agent-mcp-proxy.js");
  await runAgentMcpProxy({
    configPath,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`, () => {
    process.exitCode = 2;
  });
});
