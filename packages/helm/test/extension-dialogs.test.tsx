// @vitest-environment jsdom
// Pi's extension dialogs keep the keyboard focus on a live element: while an answer is on its way
// and after an answered dialog leaves. Asserts where focus is, not where elements sit
// (packages/helm/AGENTS.md).
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import type { HelmCommandResult } from "@karst/chat/binding";
import type { PiExtensionDialogRequest } from "@karst/chat/protocol";
import { ExtensionDialogs } from "../src/panel/extension-dialogs";
import type { HelmExtensionUiResponse } from "../src/panel/use-helm";

const CONFIRM: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d1",
  method: "confirm",
  title: "Run the migration?",
  message: "Adds a column.",
};
const SELECT: PiExtensionDialogRequest = {
  type: "extension_ui_request",
  id: "d2",
  method: "select",
  title: "Which branch?",
  options: ["main", "feature"],
};

const OK = { ok: true } as unknown as HelmCommandResult;

afterEach(() => {
  document.body.replaceChildren();
});

/** The dialogs beside a composer, answering through `respond`. */
function mount(
  initial: readonly PiExtensionDialogRequest[],
  respond: (response: HelmExtensionUiResponse) => Promise<HelmCommandResult>,
) {
  const [requests, setRequests] = createSignal(initial);
  const host = document.body.appendChild(document.createElement("div"));
  // The composer's markup (`ComposerInput`): a contenteditable textbox.
  const composer = document.createElement("div");
  composer.setAttribute("role", "textbox");
  composer.setAttribute("contenteditable", "true");
  composer.tabIndex = 0;
  composer.dataset.conversationInput = "";
  const dispose = render(
    () => <ExtensionDialogs requests={requests()} respond={respond} />,
    host.appendChild(document.createElement("div")),
  );
  host.append(composer);
  flush();
  return { host, composer, requests, setRequests, dispose };
}

const active = () => document.activeElement as HTMLElement | null;
const escape = (target: Element) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

test("a select dialog's focus stays on a live element while its answer is on its way", async () => {
  const { dispose } = mount([SELECT], () => new Promise<HelmCommandResult>(() => {}));
  try {
    // The first option takes the focus.
    await vi.waitFor(() => expect(active()?.closest("[role='group']")).not.toBeNull());
    escape(active()!);
    flush();
    // The options turn disabled; Cancel, which shows the answer is on its way, holds the focus.
    expect(active()?.dataset.helmDialogAction).toBe("cancel");
    expect((active() as HTMLButtonElement).disabled).toBe(false);
  } finally {
    dispose();
  }
});

test("an answered dialog hands the focus to the next dialog, and the last to the composer", async () => {
  let remove: ((id: string) => void) | undefined;
  const respond = async (response: HelmExtensionUiResponse): Promise<HelmCommandResult> => {
    remove?.(response.id);
    return OK;
  };
  const { composer, requests, setRequests, dispose } = mount([CONFIRM, SELECT], respond);
  // As the binding does: an answered dialog leaves `pendingUi` at once.
  remove = (id) => {
    setRequests(requests().filter((request) => request.id !== id));
    flush();
  };
  try {
    await vi.waitFor(() => expect(active()?.dataset.helmDialogAction).toBe("submit"));
    active()!.click();
    await vi.waitFor(() => expect(active()?.closest("[data-helm-dialog='select']")).not.toBeNull());
    escape(active()!);
    await vi.waitFor(() => expect(active()).toBe(composer));
  } finally {
    dispose();
  }
});
