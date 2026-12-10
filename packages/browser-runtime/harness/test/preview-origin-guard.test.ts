import { afterEach, describe, expect, it, vi } from "vitest";
import { connectLocalPreviewHost } from "../../src/preview-host.js";

afterEach(() => vi.unstubAllGlobals());
describe("browser preview origin guard", () => {
  it("refuses an own-origin SDK owner inside the project frame or outside the launcher", async () => {
    vi.stubGlobal("top", {});
    vi.stubGlobal("location", { origin: "http://host", pathname: "/" });
    await expect(connectLocalPreviewHost("http://host", "/host/preview/")).rejects.toThrow(
      "top-level launcher",
    );
    vi.stubGlobal("top", globalThis);
    vi.stubGlobal("location", { origin: "http://host", pathname: "/project" });
    await expect(connectLocalPreviewHost("http://host", "/host/preview/")).rejects.toThrow(
      "top-level launcher",
    );
  });
});
