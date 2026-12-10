// @vitest-environment jsdom
//
// The explicit Repair offer of a stopped `Program` mount.
// A person's click sends exactly one request for the saved head the
// mount reported; nothing is requested without a click; a host without `repair` or a mount with
// `repair={false}` offers nothing. A program-fault stop says it reopens on a new saved revision.
//
// The host slot is module state and accepts one host per document, so this file installs one
// fake host and switches its `repair` and the status its mounts report per case.
import { flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Program } from "../../src/image/program";
import {
  installProgramHost,
  type ProgramHost,
  type ProgramMountStatus,
  type ProgramRepairRequest,
  type ProgramRepairResult,
} from "../../src/image/program-host";

const HEAD = `mpr1_b3:${"a".repeat(32)}`;

function stopped(code: string, change: Partial<ProgramMountStatus> = {}): ProgramMountStatus {
  return {
    phase: "stopped",
    settledHead: HEAD,
    compatibility: "eligible",
    runningRevision: null,
    streaming: false,
    error: [
      {
        code,
        fault: code === "KST_PROGRAM_CLIENT_RENDER_REFUSED" ? "system" : "user",
        message: `${code}: stopped`,
        repair: { id: "resubmit-program" },
      },
    ],
    resetSignals: [],
    ...change,
  };
}

let reported: ProgramMountStatus = stopped("KST_PROGRAM_CLIENT_INSTANCE_STOPPED");
const requests: ProgramRepairRequest[] = [];
/** Pushes a status to the mounted handle, as the host does when the mount reopens. */
let push: ((status: ProgramMountStatus) => void) | undefined;
let answer: (request: ProgramRepairRequest) => Promise<ProgramRepairResult> = async () => ({
  ok: true,
  runId: "mgr1_1",
});

const host: { -readonly [K in keyof ProgramHost]: ProgramHost[K] } = {
  mount() {
    return {
      status: () => reported,
      subscribe: (listener) => {
        push = listener;
        return () => {
          push = undefined;
        };
      },
      dispose: () => undefined,
    };
  },
};
const withRepair = (): void => {
  host.repair = (request) => {
    requests.push(request);
    return answer(request);
  };
};
installProgramHost(host);

function mounted(repair?: boolean): { root: HTMLElement; dispose: () => void } {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(
    () => <Program id="orders" {...(repair === undefined ? {} : { repair })} />,
    root,
  );
  flush();
  return { root, dispose };
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  flush();
}

afterEach(() => {
  document.body.replaceChildren();
  requests.length = 0;
  delete host.repair;
  reported = stopped("KST_PROGRAM_CLIENT_INSTANCE_STOPPED");
  answer = async () => ({ ok: true, runId: "mgr1_1" });
});

describe("Program stopped notice: explicit Repair", () => {
  test("offers Repair for a program runtime stop and sends exactly one request with the saved head per click", async () => {
    withRepair();
    let settle!: (result: ProgramRepairResult) => void;
    answer = () =>
      new Promise((resolve) => {
        settle = resolve;
      });
    const { root, dispose } = mounted();
    const button = () => root.querySelector<HTMLButtonElement>("[data-program-repair]");
    expect(button()).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 10));
    flush();
    expect(requests).toEqual([]);

    click(button()!);
    click(button()!);
    expect(requests).toEqual([
      {
        programId: "orders",
        expectedHead: HEAD,
        problem: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED: stopped",
      },
    ]);
    expect(button()!.disabled).toBe(true);
    expect(
      root
        .querySelector("[data-program-repair-outcome]")
        ?.getAttribute("data-program-repair-outcome"),
    ).toBe("pending");

    settle({ ok: true, runId: "mgr1_7" });
    await vi.waitFor(() => {
      flush();
      expect(
        root
          .querySelector("[data-program-repair-outcome]")
          ?.getAttribute("data-program-repair-outcome"),
      ).toBe("started");
    });
    expect(root.querySelector("[data-program-repair-outcome]")?.textContent).toContain("mgr1_7");
    expect(button()!.disabled).toBe(false);
    expect(requests).toHaveLength(1);
    expect(root.querySelector("[data-program-reopens]")?.textContent).toBe(
      "This mount reopens when a new revision is saved.",
    );

    // The host reopened it on a new revision, and it stopped again: the old answer is gone.
    push!({ ...reported, phase: "starting", error: null });
    flush();
    expect(root.querySelector("[data-program-stopped]")).toBeNull();
    push!(
      stopped("KST_PROGRAM_CLIENT_INSTANCE_STOPPED", { settledHead: `mpr1_b3:${"b".repeat(32)}` }),
    );
    flush();
    expect(root.querySelector("[data-program-repair-outcome]")).toBeNull();
    click(button()!);
    expect(requests.at(-1)?.expectedHead).toBe(`mpr1_b3:${"b".repeat(32)}`);
    dispose();
  });

  test("an answer to a repair asked from an earlier stop never shows on a later one", async () => {
    withRepair();
    let settle!: (result: ProgramRepairResult) => void;
    answer = () =>
      new Promise((resolve) => {
        settle = resolve;
      });
    const { root, dispose } = mounted();
    const button = () => root.querySelector<HTMLButtonElement>("[data-program-repair]");
    click(button()!);
    expect(button()!.disabled).toBe(true);
    // The mount reopens on a new revision and stops again before the answer arrives.
    push!({ ...reported, phase: "starting", error: null });
    flush();
    push!(
      stopped("KST_PROGRAM_CLIENT_INSTANCE_STOPPED", { settledHead: `mpr1_b3:${"b".repeat(32)}` }),
    );
    flush();
    expect(button()!.disabled).toBe(false);
    settle({ ok: true, runId: "mgr1_old" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    flush();
    expect(root.querySelector("[data-program-repair-outcome]")).toBeNull();
    expect(requests).toHaveLength(1);
    dispose();
  });

  test("a stop of a program with no saved head yet says it reopens when one is saved, without Repair", () => {
    withRepair();
    reported = {
      ...stopped("KST_PROGRAM_HEAD_CONFLICT"),
      settledHead: null,
      error: [
        {
          code: "KST_PROGRAM_HEAD_CONFLICT",
          fault: "user",
          message: "KST_PROGRAM_HEAD_CONFLICT: missing",
          repair: {
            id: "refresh-program-head",
            params: { reason: "missing", programId: "orders", currentHead: null },
          },
        },
      ],
    };
    const { root, dispose } = mounted();
    expect(root.querySelector("[data-program-reopens]")).not.toBeNull();
    expect(root.querySelector("[data-program-repair]")).toBeNull();
    dispose();
  });

  test("shows a coded refusal as the answer", async () => {
    withRepair();
    reported = stopped("KST_PROGRAM_SUSPENDED");
    answer = async () => ({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_GENERATION_REFUSED",
        fault: "user",
        message: "KST_PROGRAM_GENERATION_REFUSED: busy",
        repair: { id: "retry-after", params: { reason: "busy" } },
      },
    });
    const { root, dispose } = mounted();
    click(root.querySelector("[data-program-repair]")!);
    await vi.waitFor(() => {
      flush();
      const outcome = root.querySelector("[data-program-repair-outcome]");
      expect(outcome?.getAttribute("data-program-repair-outcome")).toBe(
        "KST_PROGRAM_GENERATION_REFUSED",
      );
      expect(outcome?.textContent).toBe("KST_PROGRAM_GENERATION_REFUSED: busy");
    });
    dispose();
  });

  test("offers nothing when the host has no repair, the stop is a host fault, no head is saved, or repair={false}", () => {
    reported = stopped("KST_PROGRAM_SUSPENDED");
    let view = mounted();
    expect(view.root.querySelector("[data-program-stopped]")).not.toBeNull();
    expect(view.root.querySelector("[data-program-repair]")).toBeNull();
    view.dispose();

    withRepair();
    reported = stopped("KST_PROGRAM_CLIENT_RENDER_REFUSED");
    view = mounted();
    expect(
      view.root.querySelector("[data-program-stopped]")?.getAttribute("data-program-stopped"),
    ).toBe("KST_PROGRAM_CLIENT_RENDER_REFUSED");
    expect(view.root.querySelector("[data-program-repair]")).toBeNull();
    expect(view.root.querySelector("[data-program-reopens]")).toBeNull();
    view.dispose();

    reported = stopped("KST_PROGRAM_CLIENT_INSTANCE_STOPPED", { settledHead: null });
    view = mounted();
    expect(view.root.querySelector("[data-program-repair]")).toBeNull();
    view.dispose();

    // A surface with its own repair control asks the notice for none; the reopen hint stays.
    reported = stopped("KST_PROGRAM_SUSPENDED");
    view = mounted(false);
    expect(view.root.querySelector("[data-program-repair]")).toBeNull();
    expect(view.root.querySelector("[data-program-reopens]")).not.toBeNull();
    view.dispose();
    expect(requests).toEqual([]);
  });
});
