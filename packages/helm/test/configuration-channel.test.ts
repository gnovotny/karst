import { describe, expect, test } from "vitest";
import type { ConfigurationStatusV1 } from "../src/configuration-protocol";
import { HELM_CLIENT_HEADER } from "@karst/chat/binding";
import { createConfigurationChannel } from "../src/panel/configuration-channel";

const DIGEST = "a".repeat(64);
const status = (over: Partial<ConfigurationStatusV1> = {}): ConfigurationStatusV1 => ({
  revision: 1,
  outcome: "status",
  digest: DIGEST,
  text: "{}\n",
  drift: { state: "current" },
  settings: [
    {
      path: "style.tailwind",
      group: "Style",
      label: "Tailwind",
      help: "Compile Tailwind.",
      kind: "boolean",
      default: true,
      written: "absent",
      running: true,
      editable: true,
    },
  ],
  ...over,
});
const stale = {
  revision: 1,
  outcome: "refused",
  diagnostics: [
    { code: "KST_CONFIGURATION_CHANGED_ON_DISK", fault: "user", message: "The file changed." },
  ],
};

describe("configuration channel", () => {
  const channel = (
    respond: (body: unknown) => Response | Promise<Response>,
    clientId: string | null = "pbc1_test",
  ) => {
    const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    return {
      requests,
      channel: createConfigurationChannel({
        clientId: () => clientId,
        fetch: async (url, init) => {
          const body = JSON.parse(init.body as string) as unknown;
          requests.push({ url, headers: init.headers as Record<string, string>, body });
          return respond(body);
        },
      }),
    };
  };

  test("posts the three commands to the route with the client header", async () => {
    const f = channel(() => Response.json(status()));
    await f.channel.status();
    await f.channel.set(DIGEST, [{ path: "style.tailwind", remove: true }]);
    await f.channel.replace(DIGEST, "{}");
    expect(f.requests.map((request) => request.body)).toEqual([
      { kind: "status" },
      { kind: "set", basis: DIGEST, changes: [{ path: "style.tailwind", remove: true }] },
      { kind: "replace", basis: DIGEST, text: "{}" },
    ]);
    expect(new Set(f.requests.map((request) => request.url))).toEqual(
      new Set(["/__karst/configuration/commands"]),
    );
    expect(f.requests.every((request) => request.headers[HELM_CLIENT_HEADER] === "pbc1_test")).toBe(
      true,
    );
  });

  test("a 200 status is served and parsed", async () => {
    expect(await channel(() => Response.json(status())).channel.status()).toMatchObject({
      kind: "served",
      value: { digest: DIGEST },
    });
  });

  test("404 and a missing client id are unavailable", async () => {
    expect(await channel(() => new Response("", { status: 404 })).channel.status()).toEqual({
      kind: "unavailable",
    });
    expect(await channel(() => Response.json(status()), null).channel.status()).toEqual({
      kind: "unavailable",
    });
  });

  test("a coded refusal is refused with its diagnostics", async () => {
    expect(
      await channel(() => Response.json(stale, { status: 409 })).channel.set(DIGEST, [
        { path: "style.tailwind", value: false },
      ]),
    ).toEqual({ kind: "refused", diagnostics: stale.diagnostics });
  });

  test("a malformed body, a status that is not 200 and a refusal that is 200 are unknown", async () => {
    expect(await channel(() => Response.json({ revision: 2 })).channel.status()).toMatchObject({
      kind: "unknown",
    });
    expect(await channel(() => new Response("not json")).channel.status()).toMatchObject({
      kind: "unknown",
    });
    expect(
      await channel(() => new Response("boom", { status: 500 })).channel.status(),
    ).toMatchObject({ kind: "unknown" });
    expect(
      await channel(() => Response.json(status(), { status: 409 })).channel.status(),
    ).toMatchObject({ kind: "unknown" });
    expect(await channel(() => Response.json(stale)).channel.status()).toMatchObject({
      kind: "unknown",
    });
  });

  test("a failing fetch is unknown", async () => {
    const failing = createConfigurationChannel({
      clientId: () => "pbc1_test",
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await failing.status()).toMatchObject({
      kind: "unknown",
      message: expect.stringContaining("offline"),
    });
  });
});
