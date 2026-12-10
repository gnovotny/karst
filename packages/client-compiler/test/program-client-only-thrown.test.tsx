// @vitest-environment jsdom
//
// When the mount passed to the hydration session throws, the session
// itself ends the document hydration as failed, so no caller has to. Content created by that pass
// keeps its fallback and never reaches the host. Its own file: the document hydrates once per
// module graph.
import { flush } from "solid-js";
import { hydrate } from "@solidjs/web";
import { expect, test } from "vitest";

import { documentHydrationPending } from "../../client-runtime/src/image/document-hydration";
import { openHydrationSession } from "../../client-runtime/src/image/hydration";
import { App } from "./fixtures/program-page";
import { installFakeHost, RENDER_ID, serverRenderedRoot } from "./fixtures/program-ssr";

test("a throwing hydrate clears the document flag; the fallback stays and the host is never called", async () => {
  const mounts = installFakeHost();
  const { root } = await serverRenderedRoot();
  const placeholder = root.querySelector("p.placeholder");

  const session = openHydrationSession({
    renderId: RENDER_ID,
    clientOnlySlots: [],
    derivedRegions: [],
  });
  expect(() =>
    session.hydrate((options) => {
      hydrate(() => <App />, root, options);
      throw new Error("mount failed after hydrate");
    }),
  ).toThrow("mount failed after hydrate");
  expect(documentHydrationPending()).toBeUndefined();

  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
    flush();
  }
  expect(root.querySelector("p.placeholder")).toBe(placeholder);
  expect(root.querySelector("[data-program-mount]")).toBeNull();
  expect(mounts).toHaveLength(0);
});
