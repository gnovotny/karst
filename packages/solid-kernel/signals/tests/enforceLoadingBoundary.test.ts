// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/enforceLoadingBoundary.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import {
  createErrorBoundary,
  createLoadingBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  enforceLoadingBoundary,
  flush
} from "../src/index.js";

describe("enforceLoadingBoundary (A6: ASYNC_OUTSIDE_LOADING_BOUNDARY is warn-only)", () => {
  let warnSpy!: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    enforceLoadingBoundary(false);
    flush();
  });

  it("warns when async pending propagates to root without a boundary", () => {
    enforceLoadingBoundary(true);

    expect(() => {
      createRoot(() => {
        const value = createMemo(() => new Promise<string>(() => {}));
        createRenderEffect(value, () => {});
      });
    }).not.toThrow();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Loading boundary"));
  });

  it("does not warn when createLoadingBoundary catches the pending", () => {
    enforceLoadingBoundary(true);

    expect(() => {
      createRoot(() => {
        const value = createMemo(() => new Promise<string>(() => {}));
        const boundary = createLoadingBoundary(value, () => "loading");
        createRenderEffect(boundary, () => {});
      });
    }).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("warns through createErrorBoundary — pending is not an error (#2822)", () => {
    // A pending async read without a `Loading` ancestor defers the mount; it is
    // not an error, so an `Errored` above must neither catch it nor suppress
    // the diagnostic. (Enforcement used to route the pending to the error
    // boundary, which showed the error fallback in dev only — a dev/prod
    // divergence — and hid the warning.)
    enforceLoadingBoundary(true);
    let caughtError: unknown;

    expect(() => {
      createRoot(() => {
        createErrorBoundary(
          () => {
            const value = createMemo(() => new Promise<string>(() => {}));
            createRenderEffect(value, () => {});
          },
          err => {
            caughtError = err;
          }
        );
      });
    }).not.toThrow();

    expect(caughtError).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Loading boundary"));
  });

  it("does not warn when disabled", () => {
    enforceLoadingBoundary(false);

    expect(() => {
      createRoot(() => {
        const value = createMemo(() => new Promise<string>(() => {}));
        createRenderEffect(value, () => {});
      });
    }).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
  });
});
