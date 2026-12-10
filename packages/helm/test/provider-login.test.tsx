// @vitest-environment jsdom
// The login check on any page, not only karstbox: it follows the launch reply's `loginRequired`,
// re-reads on a settings change, keeps its last answer when a read fails, and sends no command.
// A Karst key is added only when OpenRouter's `GET /api/v1/key` answers 200 for a key of the Karst
// workspace that is no management key; the Karst tab shows each refusal's code and the balances.
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { KARST_WORKSPACE_ID } from "@karst/chat/karst-provider";
import type { SettingsChannel } from "@karst/chat/settings-channel";
import { announceKarstKeysChanged, SETTINGS_CHANGED_EVENT } from "@karst/chat/settings-events";
import { HELM_LOGIN_REQUIRED_ATTRIBUTE } from "@karst/client-runtime/helm-document";
import type {
  SettingsCommandResultV1,
  SettingsCommandV1,
  SettingsLaunchV1,
} from "@karst/chat/settings-protocol";
import { karstBalanceText, karstKeyCheck, karstKeysSummary } from "../src/karst-keys";
import { addLinkedKarstKey } from "../src/panel/karst-key-link";
import { createKarstTab } from "../src/panel/karst-tab";
import { createProviderLogin } from "../src/panel/provider-login";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function channel(reply: { current: "required" | "signed-in" | "fails" }) {
  const reads = { count: 0 };
  const settings = {
    conversation: () => null,
    read: () => Promise.reject(new Error("the login check reads only the launch reply")),
    readLaunch: async (): Promise<SettingsLaunchV1> => {
      reads.count += 1;
      if (reply.current === "fails") throw new Error("launch read failed");
      return {
        revision: 1,
        launchSelection: { model: "openai-codex/gpt-6.1-terra", reasoning: "medium" },
        ...(reply.current === "required" ? { loginRequired: true as const } : {}),
        route: "agent",
        classifier: null,
        instructionSets: { projectDefault: [], options: [], groups: [] },
      } as SettingsLaunchV1;
    },
    command: () => Promise.reject(new Error("the login check sends no settings command")),
    nextLogin: () => Promise.reject(new Error("no login in this file")),
    answer: async () => undefined,
  } as unknown as SettingsChannel;
  return { settings, reads };
}

function mount(settings: SettingsChannel) {
  return createRoot((dispose) => {
    cleanup.push(dispose);
    return createProviderLogin(settings);
  });
}

async function settled(assert: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assert();
  });
}

test("starts from the document's no-credential mark until the first launch reply answers", async () => {
  const reply = { current: "signed-in" as "required" | "signed-in" | "fails" };
  const aside = document.createElement("aside");
  aside.setAttribute(HELM_LOGIN_REQUIRED_ATTRIBUTE, "");
  document.body.append(aside);
  cleanup.push(() => aside.remove());
  const marked = mount(channel(reply).settings);
  expect(marked()).toBe(true);
  await settled(() => expect(marked()).toBe(false));
  aside.remove();
  reply.current = "required";
  const unmarked = mount(channel(reply).settings);
  expect(unmarked()).toBe(false);
  await settled(() => expect(unmarked()).toBe(true));
});

test("follows the launch reply, without the karstbox flag, and re-reads on a settings change", async () => {
  expect(document.documentElement.hasAttribute("data-karstbox")).toBe(false);
  const reply = { current: "required" as "required" | "signed-in" | "fails" };
  const { settings, reads } = channel(reply);
  const loginRequired = mount(settings);
  await settled(() => expect(loginRequired()).toBe(true));

  reply.current = "signed-in";
  document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
  await settled(() => expect(loginRequired()).toBe(false));

  // A failed read keeps the last answer.
  reply.current = "fails";
  const before = reads.count;
  document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
  await settled(() => expect(reads.count).toBe(before + 1));
  expect(loginRequired()).toBe(false);
});

test("a first read that fails shows no login step", async () => {
  const { settings, reads } = channel({ current: "fails" });
  const loginRequired = mount(settings);
  await settled(() => expect(reads.count).toBe(1));
  expect(loginRequired()).toBe(false);
});

test("a read that lands after a newer one is dropped", async () => {
  const pending: ((launch: SettingsLaunchV1) => void)[] = [];
  const reply = (loginRequired: boolean) =>
    ({
      revision: 1,
      launchSelection: { model: "openai-codex/gpt-6.1-terra", reasoning: "medium" },
      ...(loginRequired ? { loginRequired: true as const } : {}),
      route: "agent",
      classifier: null,
      instructionSets: { projectDefault: [], options: [], groups: [] },
    }) as SettingsLaunchV1;
  const settings = {
    readLaunch: () => new Promise<SettingsLaunchV1>((resolve) => pending.push(resolve)),
  } as unknown as SettingsChannel;
  const loginRequired = mount(settings);
  await settled(() => expect(pending).toHaveLength(1));
  document.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
  await settled(() => expect(pending).toHaveLength(2));
  pending[1]!(reply(false));
  await settled(() => expect(loginRequired()).toBe(false));
  pending[0]!(reply(true));
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect(loginRequired()).toBe(false);
});

describe("adding a Karst key", () => {
  const key = (data: Record<string, unknown>) => ({
    data: {
      label: "sk-or-v1-abc...123",
      limit_remaining: 4.2,
      workspace_id: KARST_WORKSPACE_ID,
      is_management_key: false,
      ...data,
    },
  });

  test("a 401 or 403, another workspace and a management key are each refused with their code", () => {
    expect(karstKeyCheck(401, { error: { code: 401, message: "User not found." } })).toEqual({
      ok: false,
      reason: "karst-key-refused",
    });
    expect(karstKeyCheck(200, key({ workspace_id: "another-workspace" }))).toEqual({
      ok: false,
      reason: "karst-key-wrong-workspace",
    });
    expect(karstKeyCheck(200, key({ is_management_key: true }))).toEqual({
      ok: false,
      reason: "karst-key-management",
    });
    // A rate limit or a server error leaves the key unchecked, not refused.
    expect(karstKeyCheck(403, {})).toEqual({ ok: false, reason: "karst-key-refused" });
    expect(karstKeyCheck(429, {})).toEqual({ ok: false, reason: "karst-key-unchecked" });
    expect(karstKeyCheck(502, {})).toEqual({ ok: false, reason: "karst-key-unchecked" });
    // A 200 that names no workspace is no Karst key either.
    expect(karstKeyCheck(200, {})).toEqual({ ok: false, reason: "karst-key-wrong-workspace" });
  });

  test("a good key reads its label and balance", () => {
    expect(karstKeyCheck(200, key({}))).toEqual({
      ok: true,
      label: "sk-or-v1-abc...123",
      remaining: 4.2,
    });
    expect(karstKeyCheck(200, key({ limit_remaining: null }))).toMatchObject({ remaining: null });
  });

  test("the balance shows in dollars, and as unknown when it could not be read", () => {
    expect(karstBalanceText(4.2)).toBe("$4.20 left");
    // OpenRouter's read can be stale past the limit: it shows as nothing left.
    expect(karstBalanceText(-0.05)).toBe("$0.00 left");
    expect(karstBalanceText(null)).toBe("Balance unknown");
    expect(karstBalanceText(null, true)).toBe("Refused by OpenRouter");
  });

  test("the Providers row sums the accepted keys' balances and counts the refused ones apart", () => {
    expect(karstKeysSummary(null)).toBeNull();
    expect(karstKeysSummary([])).toBe("Not set up");
    expect(karstKeysSummary([{ remaining: 4.2 }])).toBe("1 key · $4.20 left");
    // A refused key's balance runs no turn; an unread one adds nothing; a stale overdraft adds zero.
    expect(
      karstKeysSummary([
        { remaining: 4.2 },
        { remaining: null },
        { remaining: 7, refused: true },
        { remaining: -0.05 },
      ]),
    ).toBe("4 keys · $4.20 left · 1 refused");
    expect(karstKeysSummary([{ remaining: null }, { remaining: null }])).toBe(
      "2 keys · Balance unknown",
    );
    expect(karstKeysSummary([{ remaining: 3, refused: true }])).toBe("1 key · 1 refused");
  });

  /** The settings commands the tab sends, answered by `reply`. */
  function karstChannel(
    reply: (
      command: SettingsCommandV1,
    ) => SettingsCommandResultV1 | Promise<SettingsCommandResultV1>,
  ) {
    const sent: SettingsCommandV1[] = [];
    const settings = {
      command: async (command: SettingsCommandV1) => {
        sent.push(command);
        return reply(command);
      },
    } as unknown as SettingsChannel;
    return { settings, sent };
  }
  const refused = (id: string, reason: string): SettingsCommandResultV1 => ({
    revision: 1,
    id,
    ok: false,
    status: "refused",
    error: {
      code: "KST_HELM_SETTINGS_FAILED",
      message: `helm settings operation failed (${reason})`,
      repair: { id: "review-helm-settings", params: { component: "helm-settings", reason } },
    },
  });

  test.each([
    ["karst-key-refused", "OpenRouter refused this key."],
    ["karst-key-wrong-workspace", "This is not a Karst key."],
    ["karst-key-management", "Management keys cannot run models."],
  ])("the tab shows a %s refusal under the field and keeps the list", async (reason, text) => {
    const { settings } = karstChannel((command) => refused(command.id, reason));
    const tab = createRoot((dispose) => {
      cleanup.push(dispose);
      return createKarstTab(settings);
    });
    expect(await tab.add("sk-or-v1-pasted")).toBe(false);
    flush();
    expect(tab.refusal()).toEqual({ reason, text });
    expect(tab.keys()).toBeNull();
  });

  test("a shown tab reads the keys again after a turn's key switch, and only then", async () => {
    const { settings, sent } = karstChannel((command) => ({
      revision: 1,
      id: command.id,
      ok: true,
      status: "saved",
      karstKeys: [],
    }));
    let shown = true;
    const tab = createRoot((dispose) => {
      cleanup.push(dispose);
      return createKarstTab(settings, () => shown);
    });
    // Any other settings read is not a key change: balances are read only when they may differ.
    document.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT));
    announceKarstKeysChanged();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    flush();
    expect(tab.busy()).toBe(false);
    shown = false;
    announceKarstKeysChanged();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent).toEqual([expect.objectContaining({ op: "karst-keys" })]);
  });

  test("a key switch announced while a command runs reads the keys once it ends", async () => {
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { settings, sent } = karstChannel(async (command) => {
      if (command.op === "add-karst-key") await held;
      return { revision: 1, id: command.id, ok: true, status: "saved", karstKeys: [] };
    });
    const tab = createRoot((dispose) => {
      cleanup.push(dispose);
      return createKarstTab(settings, () => true);
    });
    const added = tab.add("sk-or-v1-pasted");
    announceKarstKeysChanged();
    // One command at a time: the read waits for the add.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.map((command) => command.op)).toEqual(["add-karst-key"]);
    finish();
    expect(await added).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((command) => command.op)).toEqual(["add-karst-key", "karst-keys"]);
  });

  test("a good key comes back active with its balance, and the key never shows", async () => {
    const { settings, sent } = karstChannel((command) => ({
      revision: 1,
      id: command.id,
      ok: true,
      status: "saved",
      karstKeys: [{ id: "k1", label: "sk-or-v1-abc...123", remaining: 4.2, active: true }],
    }));
    const tab = createRoot((dispose) => {
      cleanup.push(dispose);
      return createKarstTab(settings);
    });
    expect(await tab.add("sk-or-v1-pasted")).toBe(true);
    flush();
    expect(sent).toEqual([
      expect.objectContaining({ op: "add-karst-key", key: "sk-or-v1-pasted" }),
    ]);
    expect(tab.refusal()).toBeNull();
    expect(tab.keys()).toEqual([
      { id: "k1", label: "sk-or-v1-abc...123", remaining: 4.2, active: true },
    ]);
    expect(karstBalanceText(tab.keys()![0]!.remaining)).toBe("$4.20 left");
    expect(JSON.stringify(tab.keys())).not.toContain("sk-or-v1-pasted");
  });

  test("an add in one tab makes the page's other shown tabs read the keys, not itself", async () => {
    const { settings, sent } = karstChannel((command) => ({
      revision: 1,
      id: command.id,
      ok: true,
      status: "saved",
      karstKeys: [],
    }));
    let otherShown = true;
    const [adder, other] = createRoot((dispose) => {
      cleanup.push(dispose);
      return [createKarstTab(settings, () => true), createKarstTab(settings, () => otherShown)];
    });
    expect(await adder.add("sk-or-v1-pasted")).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((command) => command.op)).toEqual(["add-karst-key", "karst-keys"]);
    await vi.waitFor(() => expect(other.keys()).toEqual([]));
    // A hidden tab reads when it comes into view instead.
    otherShown = false;
    expect(await adder.remove("k1")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.map((command) => command.op)).toEqual([
      "add-karst-key",
      "karst-keys",
      "remove-karst-key",
    ]);
  });

  test("the field's unsent text outlives the view, and only a saved add of that text clears it", async () => {
    let finish!: () => void;
    const { settings } = karstChannel(async (command) => {
      if (command.op !== "add-karst-key") return refused(command.id, "karst-key-unchecked");
      if (command.key === "sk-or-v1-bad") return refused(command.id, "karst-key-refused");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { revision: 1, id: command.id, ok: true, status: "saved", karstKeys: [] };
    });
    const tab = createRoot((dispose) => {
      cleanup.push(dispose);
      return createKarstTab(settings);
    });
    tab.setDraft("sk-or-v1-bad");
    expect(await tab.add("sk-or-v1-bad")).toBe(false);
    expect(tab.draft()).toBe("sk-or-v1-bad");

    tab.setDraft("sk-or-v1-good");
    let added = tab.add("sk-or-v1-good");
    await vi.waitFor(() => expect(finish).toBeDefined());
    finish();
    expect(await added).toBe(true);
    flush();
    expect(tab.draft()).toBe("");

    // Text typed while the add ran is not the key it saved: it stays.
    tab.setDraft("sk-or-v1-next");
    added = tab.add("sk-or-v1-next");
    await new Promise((resolve) => setTimeout(resolve, 0));
    tab.setDraft("sk-or-v1-typed-meanwhile");
    finish();
    expect(await added).toBe(true);
    flush();
    expect(tab.draft()).toBe("sk-or-v1-typed-meanwhile");
  });
});

describe("a Karst key link's key", () => {
  const tab = (
    keys: readonly { remaining: number | null; refused?: true }[] | null,
    refusal: { reason: string; text: string } | null,
  ) => ({ keys: () => keys, refusal: () => refusal });

  test("is added only after the launch read settles, failed or not, and reports the keys", async () => {
    const order: string[] = [];
    let settle!: () => void;
    const ready = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const outcome = addLinkedKarstKey("sk-or-v1-linked", {
      ready: () => ready.then(() => void order.push("ready")),
      add: async (key) => {
        order.push(`add ${key}`);
        return true;
      },
      karst: tab([{ remaining: 5 }], null),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual([]);
    settle();
    expect(await outcome).toEqual({ kind: "added", summary: "1 key · $5.00 left" });
    expect(order).toEqual(["ready", "add sk-or-v1-linked"]);

    // A launch read that fails still lets the add answer for itself.
    expect(
      await addLinkedKarstKey("k", {
        ready: () => Promise.reject(new Error("offline")),
        add: async () => true,
        karst: tab([], null),
      }),
    ).toEqual({ kind: "added", summary: "Not set up" });
  });

  test.each([
    ["karst-key-unchecked", "OpenRouter could not be reached. Try again.", true],
    ["unknown", "The keys could not be read. Try again.", true],
    ["karst-key-refused", "OpenRouter refused this key.", false],
    ["karst-key-wrong-workspace", "This is not a Karst key.", false],
    ["karst-key-management", "This is a management key.", false],
    ["karst-key-list-full", "The key list is full.", false],
    ["KST_SETTINGS_LOCKED", "The keys could not be changed. Try again.", true],
  ])(
    "a %s refusal offers Try again only when another try may help",
    async (reason, text, retry) => {
      expect(
        await addLinkedKarstKey("k", {
          ready: async () => undefined,
          add: async () => false,
          karst: tab(null, { reason, text }),
        }),
      ).toEqual({ kind: "refused", text, retry });
    },
  );

  test("an add the tab did not send (another change ran) offers Try again", async () => {
    expect(
      await addLinkedKarstKey("k", {
        ready: async () => undefined,
        add: async () => false,
        karst: tab(null, null),
      }),
    ).toEqual({ kind: "refused", text: "Another key change was running. Try again.", retry: true });
  });
});
