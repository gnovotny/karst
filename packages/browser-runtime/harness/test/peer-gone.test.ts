// Peer-gone detection in default Chrome. Chrome fires no MessagePort
// `close` event and a stream transferred from a terminated Worker never settles, so the browser runtime
// ends a pair only once the page reported the peer's end and every message the peer counted was
// received. This proves, on the real page broker, browser boot and guest Workers:
// - a byte-channel peer that writes and then exits or is killed: every chunk, then end-of-stream;
// - a thread that posts and then exits or is terminated: every message before `exit`;
// - a child launched by a thread that is terminated: its lifeline ring ends, so it exits;
// - an HTTP server whose process exits or is killed mid-body: the bytes it sent, then ECONNRESET;
// - an HTTP client whose process exits or is killed mid-upload: the handler's signal aborts;
// - a child that calls `process.exit` while its parent reads stdout slowly: every byte, then close.
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { openHarness } from "../src/harness.js";
import { headerTable } from "../../src/headers.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPTS = fileURLToPath(new URL("../runtime/peer-gone", import.meta.url));
const COUNT = 64;
const SIZE = 16 * 1024;

/** The browser runtime seams as one CommonJS module for browser-node's `require`. */
async function seamsBundle(): Promise<string> {
  const result = await build({
    stdin: {
      contents: [
        'export { allocatePid, createStartTime } from "./web/protocol.js";',
        'export { broker, browserProcess } from "./src/runtime/broker.ts";',
        'export { createDuplexChannel } from "./src/runtime/channel.ts";',
        'export { createHttpEndpoints } from "./src/runtime/http.ts";',
        'export { createWorkerFactory } from "./src/runtime/guest-factory.ts";',
        'export { createChildChannels, createProcessRuntime } from "./src/runtime/process.ts";',
      ].join("\n"),
      resolveDir: PACKAGE_ROOT,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return result.outputFiles[0]!.text;
}

interface PeerGoneRun {
  readonly result: Record<string, Record<string, unknown>>;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
}

describe("browser peer-gone detection in default Chrome", () => {
  it("ends every pair only after the dead peer's last messages, never hanging", async () => {
    const scripts: Record<string, string> = { "seams.cjs": await seamsBundle() };
    for (const name of (await readdir(SCRIPTS)).filter((file) => file.endsWith(".cjs"))) {
      scripts[name] = await readFile(join(SCRIPTS, name), "utf8");
    }
    // Boot imports the root process's entry from `<moduleBase>browser/peer-gone-entry.js`; it requires `argv[2]`.
    const served = await mkdtemp(join(tmpdir(), "browser-peer-gone-"));
    await mkdir(join(served, "browser"));
    await writeFile(
      join(served, "browser", "peer-gone-entry.js"),
      "globalThis.__browserRuntime.require(globalThis.process.argv[2]);\n",
    );
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url)), served],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);

      // Deliberately exceed the former 30 ms kill timer: termination must wait for live traffic.
      const posts = (await harness.page.evaluate(
        "import('/host/peer-gone-page.js').then((page) => page.terminatedPosts({ startupDelayMs: 100 }))",
      )) as Array<{ counted: number; received: number; ordered: boolean; closed: boolean }>;
      process.stdout.write(`peer-gone platform: ${JSON.stringify(posts)}\n`);
      for (const run of posts) {
        // Every post that returned before the Worker was stopped arrived, in order; at most the one
        // post interrupted between returning and being counted arrives uncounted.
        expect(run.ordered).toBe(true);
        expect(run.counted).toBeGreaterThan(0);
        expect(run.received - run.counted).toBeGreaterThanOrEqual(0);
        expect(run.received - run.counted).toBeLessThanOrEqual(1);
      }

      const run = (await harness.page.evaluate(
        `import('/host/peer-gone-page.js').then((page) => page.runPeers(${JSON.stringify({
          imageVersion: version,
          scripts,
        })}))`,
      )) as PeerGoneRun;
      const detail = `${JSON.stringify(run.result)}\nstdout: ${run.stdout}\nstderr: ${run.stderr}\noutput: ${run.output}`;
      process.stdout.write(`peer-gone cases: ${JSON.stringify(run.result)}\n`);
      const { result } = run;
      expect(result.failed, detail).toBeUndefined();
      expect(result.slowStdout, detail).toEqual({
        events: ["exit 0", "close 0"],
        bytes: COUNT * SIZE,
      });
      expect(result.channelExit, detail).toEqual({
        ended: true,
        chunks: COUNT,
        intact: true,
        exit: { code: 0, signal: null },
      });
      expect(result.channelKill, detail).toEqual({
        ended: true,
        chunks: COUNT,
        intact: true,
        exit: { code: null, signal: "SIGKILL" },
      });
      expect(result.threadExit, detail).toEqual({
        code: 0,
        errors: [],
        received: COUNT,
        last: "exit:0",
        inOrder: true,
      });
      expect(result.threadTerminate, detail).toMatchObject({
        code: 1,
        errors: [],
        last: "exit:1",
        inOrder: true,
      });
      expect(result.threadTerminate!.received as number, detail).toBeGreaterThanOrEqual(1);
      // The child of a terminated thread lost its lifeline and exited; the root process, the
      // thread's, lives on (it printed this result).
      expect(result.threadChild, detail).toEqual({
        threadCode: 1,
        report: "watching\nlifeline-ended\n",
        childExited: true,
      });
      expect(result.httpServerExit, detail).toEqual({
        status: 200,
        chunks: [`A:${SIZE}`, `B:${SIZE}`],
        error: "ECONNRESET",
      });
      expect(result.httpServerKill, detail).toEqual({
        status: 200,
        chunks: [`A:${SIZE}`],
        error: "ECONNRESET",
      });
      for (const name of ["httpClientExit", "httpClientKill"]) {
        expect(result[name], detail).toEqual({
          first: "some",
          bodyError: "ECONNRESET",
          aborted: true,
        });
      }
    } finally {
      await harness.close();
      await rm(served, { recursive: true, force: true });
    }
  }, 600_000);
});
