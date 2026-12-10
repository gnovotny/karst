import { describe, expect, it } from "vitest";

import {
  appendInstalledDiagnosticRow,
  boundInstalledDiagnosticText,
  captureInstalledBrowserFailure,
  compilerReadinessPhaseTrace,
  installedDiagnosticUrl,
  preserveInstalledFailure,
} from "./installed-slow-diagnostics";

describe("installed slow-test diagnostics", () => {
  it("removes URL credentials, queries, and fragments from retained diagnostics", () => {
    expect(
      installedDiagnosticUrl("https://user:secret@example.test/assets/app.js?token=secret#private"),
    ).toBe("https://example.test/assets/app.js");
    expect(installedDiagnosticUrl("not a URL")).toBe("[invalid-url]");
  });

  it("bounds text and retains the compiler/readiness phase tail", () => {
    const bounded = boundInstalledDiagnosticText("x".repeat(40_000));
    expect(bounded).toContain("…[truncated]");
    expect(bounded!.length).toBeLessThan(40_000);
    expect(
      Buffer.byteLength(boundInstalledDiagnosticText("🌲".repeat(40_000))!, "utf8"),
    ).toBeLessThanOrEqual(32_000);
    expect(
      compilerReadinessPhaseTrace(
        [
          "ordinary noise",
          "compiler: transpile started",
          "ordinary noise",
          "readiness: serving-ready",
        ].join("\n"),
      ),
    ).toEqual(["compiler: transpile started", "readiness: serving-ready"]);
  });

  it("keeps the original exception when restoration also fails", () => {
    const original = new Error("browser wait for #release timed out");
    const restoration = new Error("restoration failed");
    const preserved = preserveInstalledFailure(original, {
      restoration: {
        name: restoration.name,
        message: restoration.message,
        stack: restoration.stack,
      },
      cleanup: undefined,
      compilerReadinessPhaseTrace: ["readiness: serving-ready"],
      browser: undefined,
    });
    expect(preserved.cause).toBe(original);
    expect(preserved.message).toContain(original.message);
    expect(preserved.message).toContain("T7.4 installed diagnostics");
    expect(
      (preserved as Error & { readonly diagnostics?: { readonly restoration?: unknown } })
        .diagnostics,
    ).toMatchObject({ restoration: { message: restoration.message } });
  });

  it("retains browser and cleanup evidence when restoration fails later", async () => {
    const original = new Error("browser wait failed");
    const browser = await captureInstalledBrowserFailure({
      page: {
        evaluate: async () => ({
          url: "http://127.0.0.1/",
          title: "Karst",
          readyState: "interactive",
          html: "<main>held</main>",
          expectedSelectors: { "#release": false },
        }),
      },
      pageErrors: [],
      consoleErrors: [],
      failedRequests: [],
      expectedSelectors: ["#release"],
    });
    const browserFailure = preserveInstalledFailure(original, {
      restoration: undefined,
      cleanup: { name: "Error", message: "browser close failed", stack: undefined },
      compilerReadinessPhaseTrace: ["readiness: serving-ready"],
      browser,
    });
    const restoredFailure = preserveInstalledFailure(browserFailure, {
      restoration: { name: "Error", message: "source restoration failed", stack: undefined },
      cleanup: undefined,
      compilerReadinessPhaseTrace: [],
      browser: undefined,
    });
    expect(restoredFailure.cause).toBe(original);
    expect(
      (
        restoredFailure as Error & {
          readonly diagnostics: {
            readonly restoration?: { readonly message: string };
            readonly cleanup?: { readonly message: string };
            readonly browser?: {
              readonly render: { readonly expectedSelectors: Record<string, boolean> };
            };
          };
        }
      ).diagnostics,
    ).toMatchObject({
      restoration: { message: "source restoration failed" },
      cleanup: { message: "browser close failed" },
      browser: { render: { expectedSelectors: { "#release": false } } },
    });
  });

  it("bounds retained event rows and keeps the most recent observations", async () => {
    const rows: string[] = [];
    for (let index = 0; index < 100; index += 1)
      appendInstalledDiagnosticRow(rows, `failure-${index}`);
    expect(rows).toHaveLength(80);
    expect(rows[0]).toBe("failure-20");
    expect(rows.at(-1)).toBe("failure-99");
    const evidence = await captureInstalledBrowserFailure({
      page: {
        evaluate: async () => ({
          url: "http://127.0.0.1/",
          title: "Karst",
          readyState: "interactive",
          html: "<main />",
          expectedSelectors: {},
        }),
      },
      pageErrors: Array.from({ length: 100 }, (_, index) => `page-${index}`),
      consoleErrors: [],
      failedRequests: [],
    });
    expect(evidence.pageErrors).toHaveLength(80);
    expect(evidence.pageErrors[0]).toBe("page-20");
  });

  it("keeps separate render and network evidence for a missing release control", async () => {
    const evidence = await captureInstalledBrowserFailure({
      page: {
        evaluate: async () => ({
          url: "http://127.0.0.1:1234/",
          title: "Karst",
          readyState: "interactive",
          html: '<main id="fallback">not ready</main>',
          expectedSelectors: { "#release": false },
        }),
      },
      pageErrors: ["render failed"],
      consoleErrors: ["console failed"],
      failedRequests: ["http://127.0.0.1:1234/assets/app.js: net::ERR_FAILED"],
      expectedSelectors: ["#release"],
    });
    expect(evidence.pageErrors).toEqual(["render failed"]);
    expect(evidence.render.expectedSelectors).toEqual({ "#release": false });
    expect(evidence.render.html).toContain("fallback");
    expect(evidence.network.failedRequests).toEqual([
      "http://127.0.0.1:1234/assets/app.js: net::ERR_FAILED",
    ]);
  });
});
