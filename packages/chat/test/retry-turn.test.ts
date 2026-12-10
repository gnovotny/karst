// When a failed turn offers Retry, and on which reply (`retryableReply`).
import { describe, expect, test } from "vitest";
import {
  HELM_KARST_RETRY_CUSTOM_TYPE,
  HELM_RETRY_CUSTOM_TYPE,
  HELM_TURN_END_CUSTOM_TYPE,
} from "../src/protocol";
import {
  initialHelmState,
  PI_EXITED_MID_MESSAGE,
  type HelmMessage,
  type HelmState,
} from "../src/state";
import { retryableReply } from "../src/retry-turn";

function user(text: string, ordinal = 0): HelmMessage {
  return {
    role: "user",
    key: `m${String(ordinal)}`,
    timestamp: 0,
    parts: [{ kind: "text", key: `m${String(ordinal)}:0`, text, final: true }],
  };
}

function assistant(
  stopReason: Extract<HelmMessage, { role: "assistant" }>["stopReason"],
  ordinal = 1,
): HelmMessage {
  return {
    role: "assistant",
    key: `m${String(ordinal)}`,
    timestamp: 0,
    parts: [],
    provider: "p",
    model: "m",
    stopReason,
  };
}

function record(customType: string, ordinal: number): HelmMessage {
  return {
    role: "custom",
    key: `m${String(ordinal)}`,
    timestamp: 0,
    parts: [],
    customType,
    display: false,
  };
}

function state(messages: readonly HelmMessage[], changes: Partial<HelmState> = {}): HelmState {
  return { ...initialHelmState, messages, ...changes };
}

describe("retryable reply", () => {
  test("a turn that ended in an error offers its failed reply", () => {
    expect(retryableReply(state([user("build it"), assistant("error")]))).toBe("m1");
  });

  test("a turn of several replies offers its last, failed one", () => {
    const turn = [user("build it"), assistant("toolUse"), assistant("error", 2)];
    expect(retryableReply(state(turn))).toBe("m2");
  });

  test("the run's end record and a retry's record after the failed reply still offer it", () => {
    const failed = [user("build it"), assistant("error")];
    expect(retryableReply(state([...failed, record(HELM_TURN_END_CUSTOM_TYPE, 9)]))).toBe("m1");
    // A re-run that wrote its record and never replied: the failed reply is still the last.
    expect(retryableReply(state([...failed, record(HELM_RETRY_CUSTOM_TYPE, 8)]))).toBe("m1");
    expect(retryableReply(state([...failed, record(HELM_KARST_RETRY_CUSTOM_TYPE, 8)]))).toBe("m1");
    // A re-run that failed again offers its own reply.
    expect(
      retryableReply(state([...failed, record(HELM_RETRY_CUSTOM_TYPE, 8), assistant("error", 2)])),
    ).toBe("m2");
  });

  test("a stopped turn offers its stopped reply, also one stopped during Pi's retry wait", () => {
    expect(retryableReply(state([user("build it"), assistant("aborted")]))).toBe("m1");
    const failed = assistant("error") as Extract<HelmMessage, { role: "assistant" }>;
    const cancelled = {
      ...failed,
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000, outcome: "cancelled" as const },
    };
    expect(retryableReply(state([user("build it"), cancelled]))).toBe("m1");
    // A Stop while a tool ran: the aborted reply follows the tool's result.
    const tool: HelmMessage = { role: "toolResult", key: "m2", timestamp: 0, parts: [] } as never;
    expect(
      retryableReply(
        state([user("build it"), assistant("toolUse"), tool, assistant("aborted", 3)]),
      ),
    ).toBe("m3");
    // Pi exiting mid-reply: the partial reply never reached Pi's session, so Pi has none to re-run.
    const exited = { ...assistant("aborted"), errorMessage: PI_EXITED_MID_MESSAGE } as HelmMessage;
    expect(retryableReply(state([user("build it"), exited], { connection: "ended" }))).toBeNull();
    // A turn cut by the output limit is neither.
    expect(retryableReply(state([user("build it"), assistant("length")]))).toBeNull();
  });

  test("a finished turn, a streaming one and a new message offer nothing", () => {
    expect(retryableReply(state([]))).toBeNull();
    expect(retryableReply(state([user("build it")]))).toBeNull();
    for (const stopReason of ["stop", "toolUse", "pending"] as const) {
      expect(retryableReply(state([user("build it"), assistant(stopReason)]))).toBeNull();
    }
    expect(
      retryableReply(state([user("a"), assistant("error"), user("b", 2), assistant("stop", 3)])),
    ).toBeNull();
    expect(retryableReply(state([user("a"), assistant("error"), user("b", 2)]))).toBeNull();
  });

  test("nothing is offered while work runs or waits", () => {
    const failed = [user("build it"), assistant("error")];
    expect(retryableReply(state(failed, { connection: "running" }))).toBeNull();
    expect(retryableReply(state(failed, { connection: "starting" }))).toBeNull();
    expect(
      retryableReply(state(failed, { queue: { steering: [], followUp: [], host: ["next"] } })),
    ).toBeNull();
    expect(
      retryableReply(state(failed, { classifierTurn: { turnId: "t", stage: "route" } as never })),
    ).toBeNull();
  });

  test("Pi having exited still offers it: the service starts Pi for the re-run", () => {
    expect(
      retryableReply(state([user("build it"), assistant("error")], { connection: "ended" })),
    ).toBe("m1");
  });
});
