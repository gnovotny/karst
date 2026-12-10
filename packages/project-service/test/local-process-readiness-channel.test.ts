import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";
import {
  PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT,
  projectServiceHostChildActivationRefusal,
  projectServiceHostChildCommandRefusal,
  readChildJsonLine,
  createChildJsonLineReader,
} from "@karst/app-host/project-service-child-channels";

import {
  childFailureFromActivationRefusal,
  childFailureFromReadiness,
  localProcessChildFailure,
  LocalProcessChildFailureError,
} from "../src/local-process-readiness-channel.js";

const identity = Object.freeze({
  token: "0123456789abcdef0123456789abcdef",
  processId: 321,
  generation: 7,
  manifestDigest: "b3:manifest",
  versionId: "b3:version",
});

describe("local process readiness failure channel", () => {
  it("retains an exact coded permanent child refusal", () => {
    const refusal = Object.assign(
      new Error("KST_DATABASE_EXECUTION_FAILED: selected shape owner differs"),
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        candidateDisposition: "permanent" as const,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({ component: "shape-database", phase: "compose" }),
        }),
      },
    );

    const decoded = childFailureFromReadiness(
      localProcessChildFailure(identity, refusal),
      identity,
    );

    expect(decoded).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      message: refusal.message,
      candidateDisposition: "permanent",
      repair: {
        id: "report-system-fault",
        params: { component: "shape-database", phase: "compose" },
      },
    });
  });

  it("carries a repair whose parameters are string lists", () => {
    // A user refusal the shape lifecycle raises; `values` is a string list.
    const rows = Object.assign(
      new Error("KST_EXISTING_ROWS_VIOLATE_SHAPE: 2 note rows hold values the target enum removes"),
      {
        code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
        fault: "user" as const,
        repair: Object.freeze({
          id: "resolve-shape-row-violations",
          params: Object.freeze({
            entity: "note",
            field: "state",
            constraint: "enum",
            rows: "2",
            values: Object.freeze(["void"]),
          }),
        }),
      },
    );

    const decoded = childFailureFromReadiness(
      JSON.parse(JSON.stringify(localProcessChildFailure(identity, rows))),
      identity,
    );
    expect(decoded).toMatchObject({ code: rows.code, fault: "user" });
    expect(decoded?.repair).toEqual(rows.repair);
    expect(Object.values(decoded!.repair!.params).every(Object.isFrozen)).toBe(true);
  });

  it("leaves out a repair whose parameters are neither strings nor string lists", () => {
    const decoded = childFailureFromReadiness(
      localProcessChildFailure(
        identity,
        Object.assign(new Error("KST_DATABASE_EXECUTION_FAILED: refused"), {
          code: "KST_DATABASE_EXECUTION_FAILED",
          fault: "system" as const,
          repair: { id: "report-system-fault", params: { nested: { phase: "compose" } } },
        }),
      ),
      identity,
    );
    expect(decoded).toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });
    expect(decoded?.repair).toBeUndefined();
    // A sparse list would be written with `null` in the hole, which the parent refuses whole.
    const sparse = childFailureFromReadiness(
      JSON.parse(
        JSON.stringify(
          localProcessChildFailure(
            identity,
            Object.assign(new Error("KST_EXISTING_ROWS_VIOLATE_SHAPE: refused"), {
              code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
              fault: "user" as const,
              // eslint-disable-next-line no-sparse-arrays
              repair: { id: "resolve-shape-row-violations", params: { values: [, "void"] } },
            }),
          ),
        ),
      ),
      identity,
    );
    expect(sparse).toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE", fault: "user" });
    expect(sparse?.repair).toBeUndefined();
  });

  it("codes an otherwise uncoded startup exception", () => {
    const decoded = childFailureFromReadiness(
      localProcessChildFailure(identity, new TypeError("boot envelope mismatch")),
      identity,
    );

    expect(decoded).toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      fault: "system",
      message: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: boot envelope mismatch",
    });
  });

  it("carries a loopback listen collision as typed endpoint evidence", () => {
    const listen = {
      code: "EADDRINUSE",
      syscall: "listen",
      address: "127.0.0.1",
      port: 53_392,
    };
    const collision = Object.assign(new Error("listen EADDRINUSE"), listen);
    const decode = (error: Error) =>
      childFailureFromReadiness(
        JSON.parse(JSON.stringify(localProcessChildFailure(identity, error))),
        identity,
      );
    expect(decode(collision)).toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      repair: {
        id: "report-system-fault",
        params: {
          phase: "transition",
          reason: "application-port-in-use",
          port: "53392",
        },
      },
    });
    for (const other of [
      { ...listen, code: "EACCES" },
      { ...listen, syscall: "connect" },
      { ...listen, address: "0.0.0.0" },
    ])
      expect(decode(Object.assign(new Error("other failure"), other))?.repair).toBeUndefined();
  });

  it("rejects a failure from another launch", () => {
    const encoded = localProcessChildFailure(identity, new Error("refused"));
    expect(() =>
      childFailureFromReadiness(encoded, {
        ...identity,
        generation: identity.generation + 1,
      }),
    ).toThrow("differs from the exact launch");
  });
});

describe("local process activation refusal channel", () => {
  const authority = Object.freeze({
    token: identity.token,
    generation: identity.generation,
    manifestDigest: identity.manifestDigest,
    activationDigest: `b3:${"a".repeat(32)}`,
  });
  /** The reply as the running host writes it and the parent reads it: one JSON line. */
  const replied = (error: unknown): unknown =>
    JSON.parse(
      JSON.stringify(
        projectServiceHostChildActivationRefusal(
          { ...authority, processId: identity.processId },
          error,
        ),
      ),
    );

  it("retains the running host's coded permanent refusal of a successor", () => {
    const refusal = Object.assign(
      new Error(
        'KST_DATABASE_EXECUTION_FAILED: retained storage registry names undeclared entity "todo"',
      ),
      {
        code: "KST_DATABASE_EXECUTION_FAILED",
        fault: "system" as const,
        candidateDisposition: "permanent" as const,
        repair: Object.freeze({
          id: "report-system-fault",
          params: Object.freeze({
            component: "shape-database",
            phase: "compose",
            reason: "retained-storage-inconsistent",
          }),
        }),
      },
    );

    const decoded = childFailureFromActivationRefusal(replied(refusal), authority);

    expect(decoded).toBeInstanceOf(LocalProcessChildFailureError);
    expect(decoded).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      fault: "system",
      message: refusal.message,
      candidateDisposition: "permanent",
      repair: {
        id: "report-system-fault",
        params: {
          component: "shape-database",
          phase: "compose",
          reason: "retained-storage-inconsistent",
        },
      },
    });
    // A starting child reports the same refusal identically on its readiness channel.
    const cold = childFailureFromReadiness(
      JSON.parse(JSON.stringify(localProcessChildFailure(identity, refusal))),
      identity,
    );
    // oxlint-disable-next-line typescript/no-misused-spread -- compares the two errors' own fields and message
    expect({ ...decoded, message: decoded?.message }).toEqual({ ...cold, message: cold?.message });
  });

  it("codes an otherwise uncoded successor refusal", () => {
    expect(
      childFailureFromActivationRefusal(
        replied(new TypeError("runtime successor ReleaseImage differs")),
        authority,
      ),
    ).toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      fault: "system",
      message: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: runtime successor ReleaseImage differs",
    });
  });

  it("carries the notice that the refusing host's serving state has stopped", () => {
    const stopped = JSON.parse(
      JSON.stringify(
        projectServiceHostChildActivationRefusal(
          { ...authority, processId: identity.processId, hostStopped: true },
          new Error("refused"),
        ),
      ),
    ) as Record<string, unknown>;
    expect(childFailureFromActivationRefusal(stopped, authority)).toMatchObject({
      code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
      hostStopped: true,
    });
    // A host that keeps serving its prior version says nothing.
    expect(replied(new Error("refused"))).not.toHaveProperty("hostStopped");
    expect(
      childFailureFromActivationRefusal(replied(new Error("refused")), authority)?.hostStopped,
    ).toBe(false);
    expect(() =>
      childFailureFromActivationRefusal({ ...stopped, hostStopped: false }, authority),
    ).toThrow("differs from the candidate authority");
  });

  it("rejects a refusal of another candidate", () => {
    expect(() =>
      childFailureFromActivationRefusal(replied(new Error("refused")), {
        ...authority,
        generation: authority.generation + 1,
      }),
    ).toThrow("differs from the candidate authority");
  });

  it("rejects a refusal that carries text in place of its diagnostic", () => {
    const { diagnostic: _diagnostic, ...row } = replied(new Error("refused")) as Record<
      string,
      unknown
    >;
    expect(() =>
      childFailureFromActivationRefusal(
        { ...row, message: "KST_DATABASE_EXECUTION_FAILED: refused" },
        authority,
      ),
    ).toThrow("keys are invalid");
  });

  describe("before the host authenticated the successor", () => {
    /** The reply to a command the host refused before it could vouch for any candidate digest. */
    const commandReplied = (
      command: Readonly<{ generation: number; manifestDigest: string }> | null,
      error: unknown,
    ): unknown =>
      JSON.parse(
        JSON.stringify(
          projectServiceHostChildCommandRefusal(
            { token: identity.token, command, processId: identity.processId },
            error,
          ),
        ),
      );

    it("retains the coded refusal of the exact command the parent sent", () => {
      const refusal = Object.assign(
        new Error(
          "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: production host channel successor identity is invalid",
        ),
        {
          code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
          fault: "system" as const,
          repair: Object.freeze({
            id: "report-system-fault",
            params: Object.freeze({
              component: "production-host-boot",
              reason: "envelope-mismatch",
            }),
          }),
        },
      );
      expect(
        childFailureFromActivationRefusal(
          commandReplied(
            { generation: authority.generation, manifestDigest: authority.manifestDigest },
            refusal,
          ),
          authority,
        ),
      ).toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        fault: "system",
        message: refusal.message,
        repair: refusal.repair,
      });
      expect(
        childFailureFromActivationRefusal(
          commandReplied(
            { generation: authority.generation, manifestDigest: authority.manifestDigest },
            new TypeError("runtime successor crosses the host-static boundary"),
          ),
          authority,
        ),
      ).toMatchObject({
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        message:
          "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN: runtime successor crosses the host-static boundary",
      });
      // The host authenticated nothing about the candidate, so its disposition does not cross.
      const judged = childFailureFromActivationRefusal(
        commandReplied(
          { generation: authority.generation, manifestDigest: authority.manifestDigest },
          Object.assign(new Error("KST_SERVER_ACTIVATION_HANDOFF_REFUSED: refused"), {
            code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
            fault: "system" as const,
            candidateDisposition: "permanent" as const,
          }),
        ),
        authority,
      );
      expect(judged).toMatchObject({
        code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
        fault: "system",
      });
      expect(judged?.candidateDisposition).toBeUndefined();
    });

    it("rejects a refusal of another command, of an unparsed command and from another launch", () => {
      const refused = (reply: unknown) => () => childFailureFromActivationRefusal(reply, authority);
      const error = new Error("refused");
      // A late reply to an earlier candidate names another generation.
      expect(
        refused(
          commandReplied(
            { generation: authority.generation - 1, manifestDigest: authority.manifestDigest },
            error,
          ),
        ),
      ).toThrow("differs from the command sent");
      // The host could not parse the command line, so it names no command.
      expect(refused(commandReplied(null, error))).toThrow("differs from the command sent");
      const reply = commandReplied(
        { generation: authority.generation, manifestDigest: authority.manifestDigest },
        error,
      ) as Record<string, unknown>;
      expect(refused({ ...reply, token: "f".repeat(32) })).toThrow("differs from the command sent");
      // Text in place of the diagnostic, or a field of the authenticated form, is no refusal.
      const { diagnostic, ...row } = reply;
      expect(
        refused({ ...row, message: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED: refused" }),
      ).toThrow("keys are invalid");
      expect(refused({ ...row, diagnostic, generation: authority.generation })).toThrow(
        "keys are invalid",
      );
    });
  });

  it("leaves a reply that carries a receipt to the receipt", () => {
    expect(
      childFailureFromActivationRefusal({ ok: false, receipt: {} }, authority),
    ).toBeUndefined();
    expect(childFailureFromActivationRefusal({ ok: true }, authority)).toBeUndefined();
  });
});

describe("host child failure line bound", () => {
  const entities = Array.from({ length: 400 }, (_, index) => `entity-${index}-${"n".repeat(40)}`);
  const removal = (message: string, removed: readonly string[]) =>
    Object.assign(new Error(message), {
      code: "KST_EXISTING_ROWS_VIOLATE_SHAPE",
      fault: "user" as const,
      candidateDisposition: "permanent" as const,
      repair: Object.freeze({
        id: "resolve-shape-row-violations",
        params: Object.freeze({
          entity: "note",
          field: "state",
          constraint: "enum",
          rows: "2",
          values: removed,
        }),
      }),
    });
  /**
   * The failure on each of its three rows, as the parent decodes it from the line its reader
   * returns. The reader refuses a line over its limit.
   */
  async function crossed(error: unknown): Promise<readonly LocalProcessChildFailureError[]> {
    const authority = Object.freeze({
      token: identity.token,
      generation: identity.generation,
      manifestDigest: `b3:${"d".repeat(64)}`,
      activationDigest: `b3:${"a".repeat(32)}`,
    });
    const read = async (row: unknown): Promise<unknown> => {
      const channel = new PassThrough();
      const line = readChildJsonLine(channel, 1_000);
      channel.end(`${JSON.stringify(row)}\n`);
      return line;
    };
    const process = {
      ...authority,
      processId: identity.processId,
      command: { generation: authority.generation, manifestDigest: authority.manifestDigest },
    };
    return [
      childFailureFromReadiness(await read(localProcessChildFailure(identity, error)), identity)!,
      childFailureFromActivationRefusal(
        await read(projectServiceHostChildActivationRefusal(process, error)),
        authority,
      )!,
      childFailureFromActivationRefusal(
        await read(projectServiceHostChildCommandRefusal(process, error)),
        authority,
      )!,
    ];
  }

  it("shortens a failure the reader would refuse: no repair, then a cut message", async () => {
    // JSON escapes each of these message characters to six; the repair alone exceeds the limit.
    const oversized = removal(
      `KST_EXISTING_ROWS_VIOLATE_SHAPE: ${"\u0001".repeat(4_000)}`,
      entities,
    );
    const failures = await crossed(oversized);
    // The disposition crosses on the two rows of an authenticated candidate, not on a command refusal.
    expect(failures.map((failure) => failure.candidateDisposition)).toEqual([
      "permanent",
      "permanent",
      undefined,
    ]);
    for (const failure of failures) {
      expect(failure).toMatchObject({ code: "KST_EXISTING_ROWS_VIOLATE_SHAPE", fault: "user" });
      expect(failure.repair).toBeUndefined();
      expect(failure.message.length).toBeGreaterThan("KST_EXISTING_ROWS_VIOLATE_SHAPE: ".length);
      expect(oversized.message.startsWith(failure.message)).toBe(true);
    }
    // The cut is the longest prefix that fits: one more escaped character would pass the limit.
    const row = localProcessChildFailure(identity, oversized);
    expect(JSON.stringify(row).length + 1).toBeLessThanOrEqual(
      PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT,
    );
    expect(JSON.stringify(row).length + 1 + 6).toBeGreaterThan(
      PROJECT_SERVICE_HOST_CHILD_LINE_LIMIT,
    );
  });

  it("keeps a whole repair and message that fit, and never a partial list", async () => {
    const fits = removal(
      `KST_EXISTING_ROWS_VIOLATE_SHAPE: ${"m".repeat(1_900)}`,
      entities.slice(0, 40),
    );
    for (const failure of await crossed(fits)) {
      expect(failure.message).toBe(fits.message);
      expect(failure.repair).toEqual(fits.repair);
    }
    // Only the repair is too long: the message is kept whole and the list is not cut.
    for (const failure of await crossed(removal(fits.message, entities))) {
      expect(failure.message).toBe(fits.message);
      expect(failure.repair).toBeUndefined();
    }
  });
});

describe("buffered activation reply channel", () => {
  it.each([false, true])("preserves reply and durable-row messages (split: %s)", async (split) => {
    const channel = new PassThrough();
    const reader = createChildJsonLineReader(channel);
    const reply = { ok: true, generation: 2, receipt: { versionId: "next" } };
    const row = { ok: true, kind: "activation-row", generation: 2 };
    const encoded = `${JSON.stringify(reply)}\n${JSON.stringify(row)}\n`;
    const first = reader.read(1_000);
    if (split) {
      for (const character of encoded) channel.write(character);
    } else channel.write(encoded);
    await expect(first).resolves.toEqual(reply);
    await expect(reader.read()).resolves.toEqual(row);
    channel.destroy();
    await expect(reader.read()).rejects.toThrow("closed");
  });

  it("ends an outstanding row wait when the channel closes", async () => {
    const channel = new PassThrough();
    const reader = createChildJsonLineReader(channel);
    channel.write('{"ok":true}\n');
    await expect(reader.read()).resolves.toEqual({ ok: true });
    const row = reader.read();
    channel.destroy();
    await expect(row).rejects.toThrow("closed");
  });
});
