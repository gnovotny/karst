/** Authoring's program requests: data in, data out, one request per issue. */
import { encodeOperationResult, encodeTransportTuple } from "@karst/server-operation";
import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import { describe, expect, it, vi } from "vitest";

import type { ProgramActivationCallRequest } from "../src/program-activation-port.js";
import {
  createProgramRequests,
  type ProgramActivationOwnerV1,
  type ProgramRequestPortsV1,
} from "../src/program-requests.js";
import type { ProgramStyleServiceV1 } from "../src/program-styles.js";
import { crossedProgramRequests } from "./helpers/crossed-author-requests.js";

const RELEASE = { projectId: "p", versionId: "v" } as unknown as ProjectBrowserReleaseV1;
const STYLES = {
  epochId: "sae1_b3:epoch",
  candidates: ["w-13"],
  classes: ["w-13"],
  entries: [],
  support: [],
};
const REFUSAL = {
  code: "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
  fault: "system",
  message: "no styles",
  repair: { id: "report-system-fault", params: {} },
};
const bound = async <T>(read: (() => T | undefined) | undefined) => read?.();

function owner() {
  const released: (readonly string[])[] = [];
  const calls: ProgramActivationCallRequest[] = [];
  const port = {
    async open() {
      return {
        ok: true as const,
        activationId: "mca1_one",
        revisionId: "mpr1_r",
        successor: new Uint8Array([1, 2]),
        styleCandidates: ["w-13"],
      };
    },
    async update() {
      return {
        ok: true as const,
        revisionId: "mpr1_r",
        successor: new Uint8Array([3]),
        styleCandidates: ["w-13"],
      };
    },
    async release(request: { readonly activationIds: readonly string[] }) {
      released.push(request.activationIds);
    },
    async call(request: ProgramActivationCallRequest) {
      calls.push(request);
      return { ok: true as const, value: { echoed: request.args } };
    },
  } as unknown as ProgramActivationOwnerV1;
  return { port, released, calls };
}

function requests(ports: ProgramRequestPortsV1) {
  return crossedProgramRequests(createProgramRequests(ports, bound));
}

describe("program requests", () => {
  it("answers an open with its successor and its styles, as data", async () => {
    const { port } = owner();
    const styles: ProgramStyleServiceV1 = {
      styles: vi.fn(async () => ({ ok: true as const, styles: STYLES }) as never),
    };
    const answer = await requests({ program: () => port, programStyles: () => styles }).open({
      programId: "notes",
      release: RELEASE,
      browserClientId: "pbc1_a",
      interpreted: { have: null },
    });
    expect(answer).toEqual({
      ok: true,
      activationId: "mca1_one",
      revisionId: "mpr1_r",
      successor: new Uint8Array([1, 2]),
      styles: STYLES,
    });
    expect(styles.styles).toHaveBeenCalledWith(RELEASE, ["w-13"]);
    expect(structuredClone(answer)).toEqual(answer);
  });

  it("refuses an issue whose styles refuse, and releases the activation the open made", async () => {
    const { port, released } = owner();
    const styles: ProgramStyleServiceV1 = {
      styles: async () => ({ ok: false, diagnostics: [REFUSAL] }) as never,
    };
    const asked = requests({ program: () => port, programStyles: () => styles });
    const request = {
      browserClientId: "pbc1_a",
      activationId: "mca1_one",
      interpreted: { have: null },
    };
    expect(await asked.open({ ...request, programId: "notes", release: RELEASE })).toEqual({
      ok: false,
      diagnostics: [REFUSAL],
    });
    expect(released).toEqual([["mca1_one"]]);
    expect(await asked.update({ ...request, release: RELEASE })).toEqual({
      ok: false,
      diagnostics: [REFUSAL],
    });
    // Without the page's release an issue carries no styles.
    expect(await asked.update(request)).toEqual({
      ok: true,
      revisionId: "mpr1_r",
      successor: new Uint8Array([3]),
    });
  });

  it("crosses a call as encoded arguments and answers its encoded result", async () => {
    const { port, calls } = owner();
    const mint = vi.fn((claims: { sub: string }, _now: number) => `signed:${claims.sub}`);
    const asked = requests({ program: () => port, mintUserAssertion: mint as never });
    const args = encodeTransportTuple([{ text: "a" }, 2]);
    if (!args.ok) throw new Error("arguments encode");
    const user = {
      sub: "u1",
      sid: "s1",
      name: "User",
      email: "u@example.test",
      platformRole: null,
      roles: [],
    };
    const answer = await asked.call({
      activationId: "mca1_one",
      browserClientId: "pbc1_a",
      entryId: "server:save",
      encodedArgs: args.encoded,
      user,
    });
    const expected = encodeOperationResult({ echoed: [{ text: "a" }, 2] });
    if (!expected.ok) throw new Error("result encodes");
    expect(answer).toEqual({ kind: "returned", encodedResult: expected.encoded });
    expect(calls[0]!.args).toEqual([{ text: "a" }, 2]);
    // The user is signed only as the call reaches the host.
    expect(mint).not.toHaveBeenCalled();
    expect(calls[0]!.mintUserToken?.()).toBe("signed:u1");
    expect(
      await asked.call({
        activationId: "mca1_one",
        browserClientId: "pbc1_a",
        entryId: "server:save",
        encodedArgs: "not a tuple",
      }),
    ).toEqual({ kind: "invalid" });
    expect(calls).toHaveLength(1);
  });

  it("a departed client releases its activations and the program references of the runs it requested", async () => {
    const departed: string[] = [];
    const port = {
      releaseClient: async (browserClientId: string) => {
        departed.push(`activations ${browserClientId}`);
      },
    } as unknown as ProgramActivationOwnerV1;
    const asked = requests({
      program: () => port,
      programGeneration: () => ({
        cancelStartedBy: async () => undefined,
        releaseClient: (browserClientId: string) => {
          departed.push(`runs ${browserClientId}`);
        },
      }),
    });
    await asked.releaseClient("pbc1_a");
    expect(departed.sort()).toEqual(["activations pbc1_a", "runs pbc1_a"]);
  });

  it("answers null with no program side, and the plain reads their empty value", async () => {
    const asked = requests({});
    expect(
      await asked.open({
        programId: "notes",
        release: RELEASE,
        browserClientId: "pbc1_a",
        interpreted: { have: null },
      }),
    ).toBeNull();
    expect(await asked.status(["notes"])).toBeNull();
    expect(await asked.styles({ release: RELEASE, classes: ["w-13"] })).toBeNull();
    expect(await asked.releaseClient("pbc1_a")).toBeNull();
    expect(await asked.libraryModule("/m/b3-0.js")).toBeUndefined();
    expect(await asked.exists("notes")).toBe(false);
    await expect(asked.cancelStartedBy("u1")).resolves.toBeUndefined();
  });
});
