import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { helmSidePanel, HelmSidePanelHost } from "./side-panel";

const meta = { title: "Helm/Side panel" } satisfies Meta;

export default meta;

/**
 * The side panel beside a 40 px stand-in for Helm, open on placeholder content. Drag its handle more
 * than 30 px under the 560 px minimum and it snaps to the strip; drag back to within 20 px and it
 * opens at the minimum. Home collapses, the right arrow from the strip opens.
 */
export const Snap: StoryObj<typeof meta> = {
  render: () => {
    const host = document.createElement("div");
    queueMicrotask(() =>
      helmSidePanel(document)?.open("story", "Steps", () => (
        <p class="p-4 text-sm text-muted-foreground">
          The turn's activity shows here. Resize the panel by its right edge.
        </p>
      )),
    );
    return (
      <HelmSidePanelHost
        host={host}
        closeHelm={() => undefined}
        helmOpen={() => true}
        helmShown={() => true}
        helmWidth={() => 40}
        viewport={() => 1400}
      />
    );
  },
};

/**
 * The dock's Steps: standalone content from the viewport's left edge, Studio closed. It opens at
 * 520 px and its handle resizes it, at most to the viewport less the dock's 360 px.
 */
export const Standalone: StoryObj<typeof meta> = {
  render: () => {
    const host = document.createElement("div");
    queueMicrotask(() =>
      helmSidePanel(document)?.open(
        "story",
        "Steps",
        () => (
          <p class="p-4 text-sm text-muted-foreground">
            A dock turn's activity shows here. Resize the panel by its right edge.
          </p>
        ),
        undefined,
        { standalone: true },
      ),
    );
    return (
      <HelmSidePanelHost
        host={host}
        closeHelm={() => undefined}
        helmOpen={() => false}
        helmShown={() => false}
        helmWidth={() => 0}
        viewport={() => 1400}
      />
    );
  },
};
