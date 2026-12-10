// @vitest-environment jsdom
import { expect, test } from "vitest";

import { projectionGraphRuntimeLoader } from "../src/panel/projection-graph";

// The shell (`browser-shell/src/project-browser-settings.ts`) installs `karstLoadProjectionGraph`
// on `[data-projection]`; the tab reads it from its own mount element.
const host = (load?: () => Promise<unknown>): HTMLElement => {
  const element = document.createElement("div");
  element.setAttribute("data-projection", "");
  if (load !== undefined) Object.assign(element, { karstLoadProjectionGraph: load });
  return element;
};

test("the tab takes G6 from the shell's loader on its host and checks it is the graph module", async () => {
  class Graph {}
  await expect(projectionGraphRuntimeLoader(host(async () => ({ Graph })))!()).resolves.toEqual({
    Graph,
  });
  await expect(
    projectionGraphRuntimeLoader(host(async () => ({ highlightCode() {} })))!(),
  ).rejects.toThrow(/does not export Graph/);
  await expect(
    projectionGraphRuntimeLoader(
      host(async () => {
        throw new Error("offline");
      }),
    )!(),
  ).rejects.toThrow("offline");
  // Without a served asset the shell installs no loader: the tab has no graph.
  expect(projectionGraphRuntimeLoader(host())).toBeUndefined();
});
