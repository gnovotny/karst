// Browser runtime Workers' Request/Response/Headers have Node semantics. In a
// browser realm the native classes drop Cookie, Host, Origin and Referer from a request and
// Set-Cookie from a response; `web/fetch-classes.js` keeps them. Its cases run under this Node and
// in browser-node from the browser image (classes installed as browser boot installs them), and must agree.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { openHarness } from "../src/harness.js";
import { headerTable } from "../../src/headers.js";

const SCRIPT = fileURLToPath(
  new URL("../runtime/fetch-conformance/fetch-classes.cjs", import.meta.url),
);

interface Run {
  readonly exitCode: number | string;
  readonly stdout: string;
  readonly stderr: string;
}
type Cases = Record<string, unknown>;

function result(run: Run): Cases {
  const line = run.stdout.split("\n").find((text) => text.startsWith("RESULT "));
  expect(line, `no RESULT line; exit ${String(run.exitCode)}; ${run.stderr}`).toBeDefined();
  return JSON.parse(line!.slice("RESULT ".length)) as Cases;
}

describe("Node-semantics fetch classes in the browser", () => {
  it("match Node in browser-node and keep guarded headers through the runtime HTTP framing", async () => {
    const node = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    const expected = result({
      exitCode: node.status ?? "signal",
      stdout: node.stdout,
      stderr: node.stderr,
    });
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const run = (install: boolean) =>
        harness.page.evaluate(
          `import('/host/fetch-classes-page.js').then((page) => page.runConformance(${JSON.stringify(
            { imageVersion: version, source: readFileSync(SCRIPT, "utf8"), install },
          )}))`,
        ) as Promise<Run>;
      const installed = result(await run(true));
      for (const [name, value] of Object.entries(expected)) {
        expect({ name, value: installed[name] }).toEqual({ name, value });
      }
      // Without the classes, browser-node exposes the browser's: the divergence this closes.
      const bare = result(await run(false));
      expect(bare["request headers"]).toEqual({ value: [["x-kind", "plain"]] });
      expect(
        (bare["response set-cookie"] as { value: { cookies: string[] } }).value.cookies,
      ).toEqual([]);

      const guarded = {
        cookie: "session=keep; theme=dark",
        host: "127.0.0.1:4003",
        origin: "http://127.0.0.1:4003",
        referer: "http://127.0.0.1:4003/page",
      };
      const trip = await harness.page.evaluate(
        `import('/host/fetch-classes-page.js').then((page) => page.transportRoundTrip())`,
      );
      expect(trip).toEqual({
        incoming: guarded,
        rebuilt: guarded,
        cloned: guarded,
        setCookie: ["a=1; HttpOnly", "host-reload-3000=r1; Path=/"],
        list: [
          ["content-type", "text/plain;charset=UTF-8"],
          ["set-cookie", "a=1; HttpOnly"],
          ["set-cookie", "host-reload-3000=r1; Path=/"],
          ["x-kind", "test"],
        ],
        body: "streamed body",
        native: { request: null, response: [] },
      });
    } finally {
      await harness.close();
    }
  }, 300_000);
});
