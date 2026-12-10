// @vitest-environment jsdom
// The side panel host with Studio (`docs/specs/helm.md#panel-and-composer`): standalone content (the
// dock's activity) closes Studio, shows once Studio has slid out and closes when Studio opens;
// content beside Studio hides while Studio is closed.
import { render } from "@solidjs/web";
import { createSignal } from "solid-js";
import { afterEach, expect, test } from "vitest";

import { helmSidePanel, HelmSidePanelHost } from "../src/panel/side-panel";
import { settle } from "./files-fixture";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  document.body.replaceChildren();
});

function mountHost(studioOpen: boolean, viewport = 1600) {
  const [open, setOpen] = createSignal(studioOpen);
  const [shown, setShown] = createSignal(studioOpen);
  let closes = 0;
  const host = document.body.appendChild(document.createElement("div"));
  cleanup.push(
    render(
      () => (
        <HelmSidePanelHost
          host={host}
          closeHelm={() => {
            closes += 1;
            setOpen(false);
          }}
          helmOpen={open}
          helmShown={shown}
          helmWidth={() => 520}
          viewport={() => viewport}
        />
      ),
      host,
    ),
  );
  const side = helmSidePanel(document)!;
  return { host, side, setOpen, setShown, closes: () => closes };
}

const content = () => <p>turn</p>;

test("standalone content closes an open Studio and shows once Studio has slid out", async () => {
  const studio = mountHost(true);
  studio.side.open("activity:dock", "Activity", content, undefined, { standalone: true });
  await settle();
  expect(studio.closes()).toBe(1);
  expect(studio.side.owner()).toBe("activity:dock");
  // Studio is still sliding out.
  expect(studio.host.hidden).toBe(true);
  studio.setShown(false);
  await settle();
  expect(studio.host.hidden).toBe(false);
});

test("opening Studio closes standalone content", async () => {
  const studio = mountHost(false);
  studio.side.open("activity:dock", "Activity", content, undefined, { standalone: true });
  await settle();
  expect(studio.closes()).toBe(0);
  expect(studio.host.hidden).toBe(false);
  studio.setOpen(true);
  studio.setShown(true);
  await settle();
  expect(studio.side.owner()).toBe(null);
  expect(studio.host.hidden).toBe(true);
});

test("content beside Studio leaves Studio alone and hides while Studio is closed", async () => {
  const studio = mountHost(true);
  studio.side.open("activity:1", "Activity", content);
  await settle();
  expect(studio.closes()).toBe(0);
  expect(studio.host.hidden).toBe(false);
  studio.setOpen(false);
  studio.setShown(false);
  await settle();
  expect(studio.side.owner()).toBe("activity:1");
  expect(studio.host.hidden).toBe(true);
});

test("standalone content needs room from the left edge only", () => {
  // 1000 px: no room beside a 520 px Studio, room without it.
  const { side } = mountHost(true, 1000);
  expect(side.available()).toBe(false);
  expect(side.available(true)).toBe(true);
});
