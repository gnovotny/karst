import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

it("exits cleanly on SIGTERM after Pi session catalogue code registers signal-exit", async () => {
  const shutdownWait = new URL("../src/project/shutdown-wait.ts", import.meta.url).href;
  const program = [
    `import { nodeWaitForShutdown } from ${JSON.stringify(shutdownWait)};`,
    "const shutdown = nodeWaitForShutdown();",
    'await import("@earendil-works/pi-coding-agent");',
    'process.stdout.write("ready\\n");',
    "await shutdown.wait;",
    "shutdown.cancel();",
  ].join("\n");
  const child = spawn(
    process.execPath,
    ["--import", require.resolve("tsx"), "--input-type=module", "--eval", program],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  try {
    await new Promise<void>((resolve, reject) => {
      let output = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        output += chunk;
        if (output.includes("ready\n")) resolve();
      });
      child.once("error", reject);
      child.once("exit", (code, signal) =>
        reject(
          new Error(`child exited before readiness: ${String(code)}/${String(signal)} ${stderr}`),
        ),
      );
    });
    const exited = once(child, "exit");
    expect(child.kill("SIGTERM")).toBe(true);
    const [code, signal] = await exited;
    expect({ code, signal }, stderr).toEqual({ code: 0, signal: null });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}, 30_000);
