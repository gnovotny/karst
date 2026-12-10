import { describe, expect, test } from "vitest";
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import {
  parseSecretsCommandV1,
  parseSecretsReplyV1,
  type SecretsStatusV1,
} from "../src/secrets-protocol";
import { createSecretsChannel } from "../src/panel/secrets-channel";
import { secretsAppliedNotice } from "../src/panel/secrets-applied";

const DIGEST = "a".repeat(64);
const status = (over: Partial<SecretsStatusV1> = {}): SecretsStatusV1 => ({
  revision: 1,
  outcome: "status",
  digest: DIGEST,
  names: ["API_KEY"],
  values: [],
  missing: ["WEBHOOK_SECRET"],
  malformed: [],
  ...over,
});
const stale = {
  revision: 1,
  outcome: "refused",
  diagnostics: [
    { code: "KST_ENV_FILE_CHANGED_ON_DISK", fault: "user", message: "The file changed." },
  ],
};

describe("secrets channel", () => {
  const channel = (
    respond: (body: unknown) => Response | Promise<Response>,
    clientId: string | null = "pbc1_test",
  ) => {
    const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    return {
      requests,
      channel: createSecretsChannel({
        clientId: () => clientId,
        fetch: async (url, init) => {
          const body = JSON.parse(init.body as string) as unknown;
          requests.push({ url, headers: init.headers as Record<string, string>, body });
          return respond(body);
        },
      }),
    };
  };

  test("posts both commands to the route with the client header", async () => {
    const f = channel(() => Response.json(status()));
    await f.channel.status();
    await f.channel.set(DIGEST, [
      { name: "API_KEY", value: "v" },
      { name: "OLD", remove: true },
    ]);
    expect(f.requests.map((request) => request.body)).toEqual([
      { kind: "status" },
      {
        kind: "set",
        basis: DIGEST,
        changes: [
          { name: "API_KEY", value: "v" },
          { name: "OLD", remove: true },
        ],
      },
    ]);
    expect(f.requests.map((request) => parseSecretsCommandV1(request.body))).toEqual(
      f.requests.map((request) => request.body),
    );
    expect(new Set(f.requests.map((request) => request.url))).toEqual(
      new Set(["/__karst/secrets/commands"]),
    );
    expect(f.requests.every((request) => request.headers[HELM_CLIENT_HEADER] === "pbc1_test")).toBe(
      true,
    );
  });

  test("a 200 status is served; 404 and a missing client id are unavailable; a coded refusal is refused", async () => {
    expect(await channel(() => Response.json(status())).channel.status()).toEqual({
      kind: "served",
      value: status(),
    });
    expect(await channel(() => new Response("", { status: 404 })).channel.status()).toEqual({
      kind: "unavailable",
    });
    expect(await channel(() => Response.json(status()), null).channel.status()).toEqual({
      kind: "unavailable",
    });
    expect(
      await channel(() => Response.json(stale, { status: 409 })).channel.set(DIGEST, [
        { name: "A", value: "1" },
      ]),
    ).toEqual({ kind: "refused", diagnostics: stale.diagnostics });
  });

  test("a reply carrying anything beyond names, or mismatched with its status, is unknown", async () => {
    const leaky = { ...status(), values: { API_KEY: "v" } };
    for (const body of [
      leaky,
      status({ names: ["bad name"] }),
      status({ missing: ["x-api-key"] }),
      status({ names: ["N".repeat(257)] }),
      status({ malformed: [{ line: 1, reason: "nope" as never }] }),
      { revision: 2 },
    ]) {
      expect(() => parseSecretsReplyV1(body)).toThrow();
      expect(await channel(() => Response.json(body)).channel.status()).toMatchObject({
        kind: "unknown",
      });
    }
    const reasons = status({
      names: ["N".repeat(256)],
      malformed: [
        { line: 1, reason: "invalid-utf8" },
        { line: 2, reason: "reserved-name" },
      ],
    });
    expect(parseSecretsReplyV1(reasons)).toEqual(reasons);
    expect(
      await channel(() => Response.json(status(), { status: 409 })).channel.status(),
    ).toMatchObject({ kind: "unknown" });
    expect(await channel(() => Response.json(stale)).channel.status()).toMatchObject({
      kind: "unknown",
    });
    const failing = createSecretsChannel({
      clientId: () => "pbc1_test",
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await failing.status()).toMatchObject({
      kind: "unknown",
      message: expect.stringContaining("offline"),
    });
  });

  test("a status carries values for exactly its PUBLIC_ names; a value for any other name is refused", async () => {
    const names = ["API_KEY", "PUBLIC_DOCS_URL", "PUBLICKEY", "PUBLIC_EMPTY"];
    const values = [
      { name: "PUBLIC_DOCS_URL", value: "https://docs.example" },
      { name: "PUBLIC_EMPTY", value: "" },
    ];
    const served = status({ names, values });
    expect(parseSecretsReplyV1(served)).toEqual(served);
    expect(await channel(() => Response.json(served)).channel.status()).toEqual({
      kind: "served",
      value: served,
    });
    for (const leaky of [
      [...values, { name: "API_KEY", value: "s3cr3t" }],
      [{ name: "API_KEY", value: "s3cr3t" }, ...values],
      [values[0], { name: "PUBLICKEY", value: "s3cr3t" }],
      [values[0]],
      [values[1], values[0]],
      [...values, { name: "PUBLIC_OTHER", value: "x" }],
      [values[0], { ...values[1], extra: 1 }],
      [values[0], { name: "PUBLIC_EMPTY", value: 1 }],
      { PUBLIC_DOCS_URL: "https://docs.example" },
    ]) {
      const body = status({ names, values: leaky as never });
      expect(() => parseSecretsReplyV1(body)).toThrow();
      expect(await channel(() => Response.json(body)).channel.status()).toMatchObject({
        kind: "unknown",
      });
    }
    const { values: _values, ...without } = served;
    expect(() => parseSecretsReplyV1(without)).toThrow();
  });
  test("a set reply's applied outcome parses; a failure carries a code and a reason token, never free text", async () => {
    for (const applied of [
      { outcome: "in-place" },
      { outcome: "generation" },
      { outcome: "no-server-code" },
      { outcome: "not-running" },
      { outcome: "restart-required" },
      { outcome: "failed", code: "KST_SERVER_MODULE_INIT_FAILED", reason: "initialization-failed" },
      { outcome: "failed", code: "KST_SERVER_STATE_RESET", reason: "module-state-written" },
    ] as const) {
      const served = status({ applied });
      expect(parseSecretsReplyV1(served)).toEqual(served);
      expect(
        await channel(() => Response.json(served)).channel.set(DIGEST, [{ name: "A", value: "1" }]),
      ).toEqual({ kind: "served", value: served });
    }
    for (const applied of [
      { outcome: "restarted" },
      { outcome: "in-place", value: "v" },
      { outcome: "failed", code: "KST_SERVER_MODULE_INIT_FAILED" },
      { outcome: "failed", code: "4767", reason: "initialization-failed" },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "TypeError: Invalid URL sk_live_1",
      },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-failed",
        message: "x",
      },
      {
        outcome: "failed",
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-failed",
        site: "src/a.ts:4",
      },
      null,
    ]) {
      expect(() => parseSecretsReplyV1(status({ applied: applied as never }))).toThrow();
    }
  });

  test("a save restarts only for a required restart; a required restart or a failed apply leaves a need", () => {
    const flags = (applied: SecretsStatusV1["applied"], canRestart = true) => {
      const { restart, need, code } = secretsAppliedNotice(applied, canRestart);
      return { restart, need, code };
    };
    const quiet = { restart: false, need: null, code: null };
    for (const outcome of ["in-place", "generation", "no-server-code", "not-running"] as const) {
      expect(flags({ outcome })).toEqual(quiet);
      expect(flags({ outcome }, false)).toEqual(quiet);
    }
    // The automatic restart can be busy, cancelled or refused, so the need stays until a new document.
    const required = { ...quiet, need: "restart-required" };
    expect(flags({ outcome: "restart-required" })).toEqual({ ...required, restart: true });
    expect(flags({ outcome: "restart-required" }, false)).toEqual(required);
    // A service that reports no outcome applied nothing: it counts as restart-required.
    expect(flags(undefined)).toEqual({ ...required, restart: true });
    expect(flags(undefined, false)).toEqual(required);
    const failed = {
      outcome: "failed",
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "initialization-failed",
    } as const;
    const failure = { restart: false, need: "failed", code: failed.code };
    expect(flags(failed)).toEqual(failure);
    expect(flags(failed, false)).toEqual(failure);
    expect(secretsAppliedNotice(failed, true).text).toContain("initialization-failed");
    expect(secretsAppliedNotice(failed, true).text).not.toContain(failed.code);
  });
});
