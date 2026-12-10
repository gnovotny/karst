import { describe, expect, it } from "vitest";
import { HeaderMismatchError, startOrigins } from "../../src/origins";
import { launchArgs } from "../src/harness";
import { expected113 } from "./expected-headers";

describe("origin server", () => {
  it("refuses to start when the header table disagrees with the expectation", async () => {
    const wrong = (origins: Parameters<typeof expected113>[0]) => {
      const table = expected113(origins);
      return {
        ...table,
        sandbox: { ...table.sandbox, "cross-origin-resource-policy": "same-site" },
      };
    };
    await expect(startOrigins({ expected: wrong })).rejects.toBeInstanceOf(HeaderMismatchError);
  });

  it("refuses a custom route that changes a table header", async () => {
    const origins = await startOrigins({
      expected: expected113,
      originMode: "separate",
      embedding: true,
      routes: {
        app: (request, response) => {
          if (request.url !== "/weakened") return false;
          response.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
          response.end("weakened");
          return true;
        },
      },
    });
    try {
      const weakened = await fetch(`${origins.app}/weakened`);
      expect(weakened.status).toBe(500);
      expect(weakened.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    } finally {
      await origins.close();
    }
  });

  it("rejects a launch flag that would fake cross-origin isolation", () => {
    expect(() => launchArgs(["--enable-features=SharedArrayBuffer"])).toThrow(/headers/u);
    expect(() => launchArgs(["--enable-features=CrossOriginIsolation"])).toThrow(/headers/u);
  });
});
