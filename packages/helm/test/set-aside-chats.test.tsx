// @vitest-environment jsdom
// Working state the service could not read and moved aside at open: the chat list reply names each
// folder, what it held and why, and Helm shows one muted line per folder with its reason behind Details until the
// reply stops naming them (the service drops them once a new chat starts after a list named them).
import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

import { createConversationsChannel } from "@karst/chat/binding";
import type { HelmSessionListV1 } from "@karst/chat/protocol";
import { installCatalogDomShims } from "../../catalog/test/solid-harness";
import { fakeHelmServer } from "../../chat/test/helpers/fake-helm-server";
import { HelmPanel, createConversationSelection } from "../src/panel";
import { setAsideText } from "../src/panel/conversation-rows";

const CLIENT = "pbc1_0123456789abcdef0123456789abcdef";
const SET_ASIDE = [
  {
    label: "Saved chats",
    folder: ".karst/state/conversations/unreadable-2026-11-24T12-00-00-000Z",
    reason: 'conversation index schema "karst.project/conversations/3" is not …/4',
  },
  {
    label: "Unfinished edit drafts",
    folder: ".karst/outcomes/source-targets/b3:00/unreadable-2026-11-24T12-00-00-001Z",
    reason: "project-record (source-target-authoring-v2): format 7 is unsupported",
  },
];

let restoreDom: (() => void) | undefined;
beforeAll(() => {
  restoreDom = installCatalogDomShims();
});
afterAll(() => restoreDom?.());
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
  document.body.replaceChildren();
  sessionStorage.clear();
});

function panel(list: { current: HelmSessionListV1 }) {
  const server = fakeHelmServer();
  server.replyList(() => ({ status: 200, body: list.current }));
  const channel = createConversationsChannel({ fetch: server.fetch, clientId: () => CLIENT });
  const selection = createConversationSelection(null);
  const host = document.createElement("div");
  document.body.append(host);
  const unmount = render(() => <HelmPanel channel={channel} selection={selection} />, host);
  cleanup.push(() => {
    unmount();
    channel.close();
  });
  return {
    server,
    selection,
    notice: () => host.querySelector<HTMLElement>("[data-helm-sessions-set-aside]"),
    sessions: () => host.querySelector("[data-helm-sessions]"),
  };
}

describe("working state set aside at open", () => {
  test("a row's line names what was moved and its folder", () => {
    expect(setAsideText(SET_ASIDE[0]!)).toBe(
      `Saved chats could not be read and were moved to ${SET_ASIDE[0]!.folder}.`,
    );
  });

  test("Helm's chat list shows one line per row with its reason behind Details, until the reply drops them", async () => {
    const list = { current: { sessions: [], setAside: SET_ASIDE } as HelmSessionListV1 };
    const view = panel(list);
    await vi.waitFor(() => {
      flush();
      expect(view.notice()).not.toBeNull();
    });
    expect(view.notice()!.getAttribute("role")).toBe("status");
    const rows = [...view.notice()!.querySelectorAll<HTMLElement>("[data-helm-set-aside-row]")];
    expect(rows).toHaveLength(SET_ASIDE.length);
    for (const [index, row] of SET_ASIDE.entries()) {
      expect(rows[index]!.querySelector("p")!.textContent).toBe(setAsideText(row));
      const details = rows[index]!.querySelector("details")!;
      expect(details.querySelector("summary")!.textContent).toBe("Details");
      expect(details.textContent).toContain(row.reason);
    }

    // A new chat started: the next list carries no set-aside folder.
    list.current = { sessions: [] };
    view.selection.select("elsewhere");
    await vi.waitFor(() => {
      flush();
      expect(view.notice()).toBeNull();
    });
  });

  test("a list without set-aside chats shows no line", async () => {
    const view = panel({ current: { sessions: [] } });
    await vi.waitFor(() => {
      flush();
      expect(view.sessions()).not.toBeNull();
    });
    await vi.waitFor(() => expect(view.server.lists.length).toBeGreaterThan(0));
    flush();
    expect(view.notice()).toBeNull();
  });
});
