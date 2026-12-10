// @vitest-environment jsdom
//
// A failed document hydration keeps the client-only fallback and never
// reaches the host. Its own file: the document hydrates once per module graph.
import { flush } from "solid-js";
import { hydrate } from "@solidjs/web";
import { expect, test } from "vitest";

import { documentHydrationPending } from "../../client-runtime/src/image/document-hydration";
import { openHydrationSession } from "../../client-runtime/src/image/hydration";
import { App } from "./fixtures/program-page";
import { installFakeHost, RENDER_ID, serverRenderedRoot } from "./fixtures/program-ssr";

test("a mismatched document settles ok:false; the fallback stays and the host is never called", async () => {
  const mounts = installFakeHost();
  const { root } = await serverRenderedRoot();
  // A server node nothing on the client claims: native hydration ends as a mismatch (KST_HYDRATION_FAILED).
  root.insertAdjacentHTML("beforeend", `<i _hk="${RENDER_ID}-unclaimed"></i>`);
  const placeholder = root.querySelector("p.placeholder");

  const session = openHydrationSession({
    renderId: RENDER_ID,
    clientOnlySlots: [],
    derivedRegions: [],
  });
  session.hydrate((options) => hydrate(() => <App />, root, options));
  const outcome = await session.outcome;
  expect(outcome.ok).toBe(false);
  expect(documentHydrationPending()).toBeUndefined();

  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
    flush();
  }
  expect(root.querySelector("p.placeholder")).toBe(placeholder);
  expect(root.querySelector("[data-program-mount]")).toBeNull();
  expect(mounts).toHaveLength(0);
});
