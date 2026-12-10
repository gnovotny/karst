// @vitest-environment jsdom
// A refused API key's Save (`saveKeyAgain`) holds the typed key for its fresh attempt: that
// attempt's first secret prompt is answered with it exactly once, a second refusal or a re-prompt
// does not send it again, and a cancelled attempt's prompt is not answered. An empty field, or a
// running command, starts nothing. A failure is `unknown` (the card says the key may have been
// saved) only where the key or answer may have gone through: a thrown answer or lost events, not a
// refused start.
import { createRoot, flush } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";

import type { SettingsChannel } from "@karst/chat/settings-channel";
import type {
  SettingsCommandV1,
  SettingsLoginAnswerV1,
  SettingsLoginEventV2,
  SettingsSnapshotV1,
} from "@karst/chat/settings-protocol";
import { createSignInController } from "../src/panel/provider-sign-in";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

/**
 * A settings channel whose login events the test feeds, per attempt, in order. `fails` makes the
 * start refuse, the answer throw, or the event stream throw once an answer was sent.
 */
function channel(fails?: "start" | "answer" | "events") {
  const commands: SettingsCommandV1[] = [];
  const answers: SettingsLoginAnswerV1[] = [];
  const queued = new Map<string, SettingsLoginEventV2[]>();
  const waiting = new Map<string, (event: SettingsLoginEventV2) => void>();
  let attempts = 0;
  const feed = (event: SettingsLoginEventV2): void => {
    const resolve = waiting.get(event.attemptId);
    if (resolve !== undefined) {
      waiting.delete(event.attemptId);
      resolve(event);
    } else queued.set(event.attemptId, [...(queued.get(event.attemptId) ?? []), event]);
  };
  const settings = {
    conversation: () => null,
    read: async () =>
      ({ revision: 1, generation: 1, providers: [] }) as unknown as SettingsSnapshotV1,
    readLaunch: () => Promise.reject(new Error("not read here")),
    command: async (command: SettingsCommandV1) => {
      commands.push(command);
      if (command.op !== "start-login") return { revision: 1, id: command.id, ok: true };
      if (fails === "start") return { revision: 1, id: command.id, ok: false };
      attempts += 1;
      return { revision: 1, id: command.id, ok: true, attemptId: `a${attempts}` };
    },
    nextLogin: (attemptId: string) => {
      if (fails === "events" && answers.length > 0) return Promise.reject(new Error("stream lost"));
      const next = queued.get(attemptId)?.shift();
      if (next !== undefined) return Promise.resolve(next);
      return new Promise<SettingsLoginEventV2>((resolve) => waiting.set(attemptId, resolve));
    },
    answer: async (answer: SettingsLoginAnswerV1) => {
      if (fails === "answer") throw new Error("connection reset");
      answers.push(answer);
    },
  } as unknown as SettingsChannel;
  return { settings, commands, answers, feed };
}

const secret = (attemptId: string, promptId: string): SettingsLoginEventV2 => ({
  revision: 2,
  attemptId,
  kind: "prompt",
  promptId,
  promptType: "secret",
  message: "API key",
});
const refused = (attemptId: string): SettingsLoginEventV2 => ({
  revision: 2,
  attemptId,
  kind: "done",
  outcome: "failed",
  message: "OpenAI refused the key: 401",
});

async function settled(assert: () => void): Promise<void> {
  await vi.waitFor(() => {
    flush();
    assert();
  });
}

/** A controller whose first key `sk-bad` was refused: its card shows the refused field. */
async function refusedKey() {
  const fake = channel();
  const signIn = createRoot((dispose) => {
    cleanup.push(dispose);
    return createSignInController({ channel: fake.settings });
  });
  const input = document.createElement("input");
  signIn.bindAnswer(input);
  await signIn.refresh(false);
  signIn.startSignIn("openai", "api-key");
  await settled(() => expect(signIn.activeAttempt()).toBe("a1"));
  fake.feed(secret("a1", "k1"));
  await settled(() => expect(signIn.phase()).toBe("key"));
  input.value = "sk-bad";
  const prompt = signIn.login();
  if (prompt?.kind !== "prompt") throw new Error("no prompt");
  await signIn.answer(prompt);
  fake.feed(refused("a1"));
  await settled(() => expect(signIn.phase()).toBe("refused"));
  await settled(() => expect(signIn.busy()).toBe(false));
  return { ...fake, signIn, input };
}

const sentKeys = (answers: SettingsLoginAnswerV1[]): (string | undefined)[] =>
  answers.map((a) => a.value);

test("the fresh attempt's first secret prompt takes the held key once; a re-prompt and a second refusal do not resend it", async () => {
  const { signIn, input, answers, feed } = await refusedKey();
  input.value = "sk-good";
  signIn.saveKeyAgain("openai");
  // The field is cleared as the key moves to the attempt.
  expect(input.value).toBe("");
  await settled(() => expect(signIn.activeAttempt()).toBe("a2"));
  feed(secret("a2", "k1"));
  await settled(() => expect(sentKeys(answers)).toEqual(["sk-bad", "sk-good"]));
  expect(answers[1]).toMatchObject({ attemptId: "a2", promptId: "k1" });
  // Pi asks again within the same attempt: the field shows, nothing is sent.
  feed(secret("a2", "k2"));
  await settled(() => expect(signIn.phase()).toBe("key"));
  expect(sentKeys(answers)).toEqual(["sk-bad", "sk-good"]);
  // Refused a second time: the card shows the field, and a third attempt's prompt waits for it.
  const key = signIn.login();
  if (key?.kind !== "prompt") throw new Error("no prompt");
  input.value = "sk-other";
  await signIn.answer(key);
  feed(refused("a2"));
  await settled(() => expect(signIn.phase()).toBe("refused"));
  await settled(() => expect(signIn.busy()).toBe(false));
  signIn.startSignIn("openai", "api-key");
  await settled(() => expect(signIn.activeAttempt()).toBe("a3"));
  feed(secret("a3", "k1"));
  await settled(() => expect(signIn.phase()).toBe("key"));
  expect(sentKeys(answers)).toEqual(["sk-bad", "sk-good", "sk-other"]);
});

test("Cancel after a refused key's Save: the cancelled attempt's prompt is not answered", async () => {
  const { signIn, input, answers, feed } = await refusedKey();
  input.value = "sk-good";
  signIn.saveKeyAgain("openai");
  await settled(() => expect(signIn.activeAttempt()).toBe("a2"));
  expect(signIn.dismiss()).toBe(true);
  feed(secret("a2", "k1"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect(sentKeys(answers)).toEqual(["sk-bad"]);
  expect(signIn.card()).toBeNull();
});

test("an empty field or a running command starts no attempt and keeps the typed key", async () => {
  const { signIn, input, commands } = await refusedKey();
  const starts = (): number => commands.filter((c) => c.op === "start-login").length;
  signIn.saveKeyAgain("openai");
  expect(starts()).toBe(1);
  input.value = "sk-good";
  void signIn.command({ op: "logout", provider: "anthropic" });
  flush();
  expect(signIn.busy()).toBe(true);
  signIn.saveKeyAgain("openai");
  expect(input.value).toBe("sk-good");
  await settled(() => expect(signIn.busy()).toBe(false));
  expect(starts()).toBe(1);
});

test("Escape closes a refused card", async () => {
  const { signIn } = await refusedKey();
  expect(signIn.card()).toBe("openai");
  expect(signIn.dismiss()).toBe(true);
  flush();
  expect(signIn.card()).toBeNull();
  expect(signIn.dismiss()).toBe(false);
});

/** A controller over `fails`'s channel, its API key sign-in for `openai` started. */
async function startedKey(fails: "start" | "answer" | "events") {
  const fake = channel(fails);
  const signIn = createRoot((dispose) => {
    cleanup.push(dispose);
    return createSignInController({ channel: fake.settings });
  });
  await signIn.refresh(false);
  signIn.startSignIn("openai", "api-key");
  return { ...fake, signIn };
}

test("a refused start is a certain failure, not unknown", async () => {
  const { signIn } = await startedKey("start");
  await settled(() => expect(signIn.loginError()?.provider).toBe("openai"));
  expect(signIn.loginError()?.unknown).toBeUndefined();
});

test("a key answer the channel throws on may have been saved: unknown", async () => {
  const { signIn, feed } = await startedKey("answer");
  const input = document.createElement("input");
  signIn.bindAnswer(input);
  await settled(() => expect(signIn.activeAttempt()).toBe("a1"));
  feed(secret("a1", "k1"));
  await settled(() => expect(signIn.phase()).toBe("key"));
  input.value = "sk-good";
  const prompt = signIn.login();
  if (prompt?.kind !== "prompt") throw new Error("no prompt");
  await signIn.answer(prompt);
  expect(signIn.loginError()).toMatchObject({ provider: "openai", unknown: true });
});

test("login events lost after the key was sent are unknown", async () => {
  const { signIn, feed, answers } = await startedKey("events");
  const input = document.createElement("input");
  signIn.bindAnswer(input);
  await settled(() => expect(signIn.activeAttempt()).toBe("a1"));
  feed(secret("a1", "k1"));
  await settled(() => expect(signIn.phase()).toBe("key"));
  input.value = "sk-good";
  const prompt = signIn.login();
  if (prompt?.kind !== "prompt") throw new Error("no prompt");
  await signIn.answer(prompt);
  expect(answers).toHaveLength(1);
  await settled(() =>
    expect(signIn.loginError()).toMatchObject({ provider: "openai", unknown: true }),
  );
});
