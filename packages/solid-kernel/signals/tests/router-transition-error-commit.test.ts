// VENDORED (@karst/solid-kernel) — solidjs/solid@c6b68980dfd19825eb7e5a072a4fd91ce436ace1 · 2.0.5 · branch main
// upstream path: packages/signals/tests/router-transition-error-commit.test.ts · MIT, see packages/solid-kernel/LICENSE
// edits in place are the fork; the recorded change set is packages/solid-kernel/upstream/change-set.patch — check: node scripts/solid-kernel-vendor.mjs check
// @new-seam: packages/solid-kernel/README.md

import {
  createEffect,
  createErrorBoundary,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  flush
} from "../src/index.js";

afterEach(() => flush());

it("commits a source write and its effect when a downstream async error is handled", async () => {
  const error = new Error("lazy route failed");
  let reject!: (error: unknown) => void;
  const [route, setRoute] = createSignal("/", { ownedWrite: true });
  let rendered = "";
  let external = "/";

  createRoot(() => {
    const lazyRoute = createMemo(() => {
      if (route() === "/") return "home";
      return new Promise<string>((_, fail) => (reject = fail));
    });
    const boundary = createErrorBoundary(
      () => lazyRoute(),
      caught => {
        expect(caught()).toBe(error);
        return "error";
      }
    );
    createRenderEffect(boundary, value => {
      rendered = value;
    });
    createEffect(
      route,
      value => {
        external = value;
      },
      { defer: true }
    );
  });

  flush();
  expect(rendered).toBe("home");

  setRoute("/plugins");
  flush();
  expect(route()).toBe("/");
  expect(rendered).toBe("home");
  expect(external).toBe("/");

  reject(error);
  await Promise.resolve();
  await Promise.resolve();
  flush();

  expect(rendered).toBe("error");
  expect(route()).toBe("/plugins");
  expect(external).toBe("/plugins");
});
